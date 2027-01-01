"""Stable evidence identities for resumable local jobs."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
from pathlib import Path

from app.config import settings

APP = Path(__file__).resolve().parents[1]
FRONTEND = APP.parents[1] / "frontend"


def digest(*items: object) -> str:
    return hashlib.sha256(repr(items).encode()).hexdigest()


def stamp(path: Path) -> tuple[int, int, int]:
    meta = path.stat()
    return meta.st_ino, meta.st_size, meta.st_mtime_ns


def fragment_stamp(path: Path) -> tuple[int, int, int, int]:
    # ctime changes even if the size and original mtime are restored in place.
    meta = path.stat()
    return meta.st_ino, meta.st_size, meta.st_mtime_ns, meta.st_ctime_ns


def encode_identity() -> str:
    files = [p for name in ("analysis", "encode", "media") for p in (APP / name).glob("*.py")]
    files += [APP / "worker" / "vmaf_handlers.py"]
    binary = shutil.which(settings.ffmpeg_binary)
    return digest([(p.name, p.read_bytes()) for p in sorted(files)],
                  stamp(Path(binary)) if binary else None, os.getenv("CINEMA_COMPLEXITY_FPS"),
                  os.getenv("CINEMA_EXACT_RATE_TRIALS") == "1")


def player_identity() -> str:
    paths = [*(FRONTEND / "core/playback").glob("*.ts"),
             FRONTEND / "lib/network-probe.ts", FRONTEND / "lib/api-client.ts",
             FRONTEND / "node_modules/hls.js/package.json", APP / "qc/browser_runner.py"]
    return digest([(p.name, p.read_bytes()) for p in sorted(paths) if p.is_file()])


def package_identity(root: Path, source_hash: str) -> str:
    # Hash playlists and decoder configs. Stat the immutable media files to
    # avoid streaming many GB through the CPU again at every stage boundary.
    paths = [*root.glob("master*.m3u8"), *(root / "package").rglob("*"),
             *(root / "subtitles").rglob("*.vtt")]
    h = hashlib.sha256(source_hash.encode())
    for p in sorted(paths):
        if p.suffix not in {".mp4", ".m3u8", ".vtt", ".m4s"}:
            continue
        h.update(str(p.relative_to(root)).encode())
        h.update(repr(fragment_stamp(p)).encode() if p.suffix == ".m4s" else p.read_bytes())
    return h.hexdigest()


def families(root: Path) -> list[str]:
    return sorted(p.stem.removeprefix("master-") for p in root.glob("master-*.m3u8"))


def read_receipt(path: Path) -> dict:
    evidence = json.loads(path.with_suffix(".receipt").read_text())
    if not isinstance(evidence, dict) or not isinstance(evidence.get("checks"), list):
        raise ValueError("Invalid video receipt")
    return evidence


def matches_receipt(path: Path, plan: str) -> bool:
    try:
        evidence = read_receipt(path)
        return evidence.get("signature") == digest(plan, stamp(path), evidence["checks"])
    except (OSError, ValueError):
        return False


def record_receipt(path: Path, plan: str, checks: tuple[dict, ...] = ()) -> None:
    rows = list(checks)
    evidence = {"signature": digest(plan, stamp(path), rows), "checks": rows}
    path.with_suffix(".receipt").write_text(json.dumps(evidence, allow_nan=False))


def fragment_inventory(folder: Path) -> str:
    """Fingerprint the staged fragments without reading video payloads twice."""
    h = hashlib.sha256()
    count = 0
    for entry in sorted(folder.glob("*/*")):
        if entry.suffix not in {".m4s", ".mp4", ".m3u8"}:
            continue
        h.update(str(entry.relative_to(folder)).encode())
        h.update(repr(fragment_stamp(entry)).encode())
        count += int(entry.suffix == ".m4s")
    return h.hexdigest() if count else ""


def package_intact(folder: Path) -> bool:
    try:
        expected = (folder / ".fragments").read_text()
        # Shaka's single-track masters are disposable. HLS authors the
        # complete set of variants in the parent after all tracks align.
        return bool(expected and (folder / ".inputs").is_file() and fragment_inventory(folder) == expected)
    except (OSError, ValueError):
        return False
