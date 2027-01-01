"""One-track CMAF packaging with durable, independently resumable outputs."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import struct
import time
from collections.abc import Callable, Iterable
from pathlib import Path

from app.config import settings
from app.package.alignment import _track_info
from app.package.cmaf import CmafAudioInput, CmafVideoInput, build_shaka_command
from app.qc.identity import digest, fragment_stamp, read_receipt, stamp
from app.qc.packaged_video import inspect_grid

PLAYLIST = "playlist.m3u8"


def _payload_hash(paths: Iterable[Path], pulse: Callable[[], None]) -> str:
    """Hash only the ordered compressed media bytes. MP4 box headers change on remux."""
    result = hashlib.sha256()
    for path in paths:
        pulse()
        media = False
        with path.open("rb") as f:
            end = os.fstat(f.fileno()).st_size
            while f.tell() < end:
                offset = f.tell()
                box = f.read(8)
                if len(box) != 8:
                    raise ValueError("Truncated CMAF box")
                size, kind = struct.unpack(">I4s", box)
                if size == 1:
                    extended = f.read(8)
                    if len(extended) != 8:
                        raise ValueError("Truncated CMAF box length")
                    size = int.from_bytes(extended, "big")
                elif size == 0:
                    size = end - offset
                left = offset + size - f.tell()
                if left < 0 or offset + size > end:
                    raise ValueError("Truncated CMAF payload")
                if kind != b"mdat":
                    f.seek(left, os.SEEK_CUR)
                    continue
                media |= left > 0
                while left:
                    pulse()
                    block = f.read(min(left, 1024 * 1024))
                    if not block:
                        raise ValueError("Truncated CMAF media")
                    result.update(block)
                    left -= len(block)
        if not media:
            raise ValueError(f"Missing media payload in {path.name}")
    return result.hexdigest()


def _inventory(folder: Path) -> str:
    paths = sorted(folder.iterdir())
    if not paths or any(p.is_symlink() or not p.is_file() for p in paths):
        raise ValueError("Invalid fragment directory")
    return digest([(p.name, fragment_stamp(p)) for p in paths])


def validate_remux(
    source: Path, folder: Path, video: bool, pulse: Callable[[], None]
) -> tuple[int, str]:
    """Do not discard an input based on a packager exit status alone."""
    init = folder / "init.mp4"
    playlist = folder / PLAYLIST
    info = _track_info(init)
    if not info or info[0] != ("video" if video else "audio"):
        raise ValueError("Missing init segment or wrong track kind")
    text = playlist.read_text()
    names = [
        line.strip() for line in text.splitlines() if line.strip() and not line.startswith("#")
    ]
    if (
        not text.startswith("#EXTM3U")
        or '#EXT-X-MAP:URI="init.mp4"' not in text
        or "#EXT-X-ENDLIST" not in text
        or not names
        or text.count("#EXTINF:") != len(names)
        or names != [f"seg-{i + 1}.m4s" for i in range(len(names))]
        or set(names) != {p.name for p in folder.glob("*.m4s")}
    ):
        raise ValueError("Missing segment or invalid CMAF playlist")
    if video:
        inspect_grid(folder)
    checksum = _payload_hash([source], pulse)
    if _payload_hash((folder / name for name in names), pulse) != checksum:
        raise ValueError("CMAF payload differs from encoded input")
    return len(names), checksum


def raw_path(root: Path, row, video: bool) -> Path:
    if video:
        return root / "video" / row.id / f"{row.codec}-{row.width}x{row.height}.mp4"
    return root / "audio" / row.id / "audio.m4a"


def _key(row, sha: str) -> str:
    return digest(
        sha,
        row.asset_version_id,
        row.id,
        row.codec,
        row.bitrate_bps,
        getattr(row, "width", None),
        getattr(row, "height", None),
        settings.segment_duration_seconds,
        getattr(row, "fps", None),
        getattr(row, "language", None),
        getattr(row, "channels", None),
    )


def _proof(root: Path, row) -> Path:
    return root / ".package-receipts" / (row.id + ".json")


def _save(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    if tmp.is_symlink():
        raise ValueError("Unsafe packaging receipt path")
    tmp.write_text(json.dumps(data, allow_nan=False))
    tmp.replace(path)


def packaged_track(root: Path, row, sha: str, plan: str | None = None) -> bool:
    """A playlist alone cannot stand in for an encoder checkpoint."""
    folder = root / "package" / row.id
    if not row.ready or Path(row.path) != folder / PLAYLIST:
        return False
    try:
        path = _proof(root, row)
        if folder.resolve() != folder or path.resolve() != path:
            return False
        proof = json.loads(path.read_text())
        video = getattr(row, "width", None) is not None
        if (
            proof["key"] != _key(row, sha)
            or proof["video"] is not video
            or not isinstance(proof["segments"], int)
            or proof["segments"] <= 0
            or len(proof["input_stamp"]) != 3
            or not re.fullmatch("[0-9a-f]{64}", proof["payload_sha256"])
            or proof["inventory"] != _inventory(folder)
        ):
            return False
        evidence = proof["encode"]
        if video and evidence is not None and (
            not isinstance(evidence["checks"], list) or not evidence["signature"]
        ):
            return False
        return plan is None or evidence["signature"] == digest(
            plan, tuple(proof["input_stamp"]), evidence["checks"]
        )
    except (OSError, TypeError, KeyError, ValueError):
        return False


def video_checks(root: Path, row) -> list[dict]:
    if Path(row.path).name != PLAYLIST:
        return read_receipt(Path(row.path))["checks"]
    return json.loads(_proof(root, row).read_text())["encode"]["checks"]


def seal_aligned_tracks(root: Path, rows) -> None:
    # Alignment can rewrite playlist durations and trim the last audio fragment.
    for row in rows:
        path = _proof(root, row)
        proof = json.loads(path.read_text())
        inventory = _inventory(root / "package" / row.id)
        if proof["inventory"] == inventory:
            continue
        if proof["video"]:
            raise RuntimeError("Video changed after remux verification")
        proof["inventory"] = inventory
        proof["segments"] = len(list((root / "package" / row.id).glob("seg-*.m4s")))
        _save(path, proof)


def package_track(
    root: Path,
    row,
    video: bool,
    sha: str,
    grid: float,
    context,
    executor,
    binary: str,
    progress: Callable[[int], None],
) -> int:
    """Switch the catalog row before unlinking its dedicated staging file."""
    folder = root / "package" / row.id
    receipt = _proof(root, row)
    scratch = root / ".packaging"
    if (
        not re.fullmatch(r"[a-zA-Z0-9_-]+", row.id)
        or root.name != ".staging"
        or any(p.resolve() != p for p in (folder, scratch, receipt))
    ):
        raise ValueError("Unsafe staging path for CMAF")
    expected = raw_path(root, row, video)
    if scratch.exists():
        # A hard stop can strand a partial mux even after the final commit.
        shutil.rmtree(scratch)
    if packaged_track(root, row, sha):
        proof = json.loads(receipt.read_text())
        # A crash after the DB commit can leave the verified input behind.
        if (
            expected.is_file()
            and expected.resolve() == expected
            and stamp(expected) == tuple(proof["input_stamp"])
        ):
            expected.unlink()
        return proof["segments"]

    source = Path(row.path)
    if (
        source != expected
        or source.resolve() != expected
        or not source.is_file()
        or not source.stat().st_size
    ):
        raise RuntimeError(f"Missing verified packaging input for {row.id}")
    source_stamp = stamp(source)
    encode = read_receipt(source) if video and source.with_suffix(".receipt").is_file() else None
    if folder.exists():
        # This track has a fresh encoder input. Never clear a sibling's checkpoint.
        shutil.rmtree(folder)
    required = source_stamp[1] + max(16 * 1024**2, source_stamp[1] // 50)
    if shutil.disk_usage(root).free < required:
        raise RuntimeError(
            f"No space left on device for CMAF track {row.id}: need {required / 2**30:.2f} GiB"
        )
    last_pulse = last_progress = 0.0

    def pulse() -> None:
        nonlocal last_pulse
        now = time.monotonic()
        if now - last_pulse >= 0.5:
            if context.is_cancel_requested():
                raise RuntimeError("CMAF packaging cancelled")
            context.heartbeat()
            last_pulse = now

    def pump() -> None:
        nonlocal last_progress
        now = time.monotonic()
        if now - last_progress >= 1.5:
            progress(sum(1 for _ in (scratch / row.id).glob("*.m4s")))
            last_progress = now

    try:
        pulse()
        plan = build_shaka_command(
            (CmafVideoInput(source, scratch, row.id),) if video else (),
            () if video else (CmafAudioInput(source, scratch, row.id, row.language or "und"),),
            scratch,
            grid,
        )
        executor.run(
            [binary, *plan.command[1:]],
            cancel=context.is_cancel_requested,
            heartbeat=context.heartbeat,
            pump=pump,
        )
        candidate = scratch / row.id
        count, checksum = validate_remux(source, candidate, video, pulse)
        if stamp(source) != source_stamp or context.is_cancel_requested():
            raise RuntimeError("CMAF input changed or packaging cancelled")
        folder.parent.mkdir(exist_ok=True)
        candidate.rename(folder)
        _save(
            receipt,
            dict(
                key=_key(row, sha),
                input_stamp=source_stamp,
                encode=encode,
                video=video,
                segments=count,
                payload_sha256=checksum,
                inventory=_inventory(folder),
            ),
        )
        row.path = str(folder / PLAYLIST)
        try:
            context.session.commit()
        except Exception:
            context.session.rollback()
            row.path = str(source)
            raise
        if source.resolve() == expected and stamp(source) == source_stamp:
            source.unlink()
        return count
    finally:
        if scratch.is_dir():
            shutil.rmtree(scratch)
