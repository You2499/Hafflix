"""Post-publish pruning of oversized encode intermediates.

Each published version keeps two copies of the same bytes: the encoded
``video/*.mp4`` renditions (shaka-packager *inputs*) and the ``package/``
HLS segments (what players actually stream). Once the package verifies
complete, the MP4s are dead weight — typically ~50% of a title.

Used two ways: the CLEANUP pipeline stage calls
:func:`prune_video_intermediates` after publish, and operators run this
module directly for the existing library::

    python -m app.storage.prune --library-root backend/cinema/library
    python -m app.storage.prune --library-root backend/cinema/library --apply

Without ``--apply`` this is a dry-run report. Versions with an active
(QUEUED/RUNNING) job are always skipped. stdlib only.
"""

from __future__ import annotations

import argparse
import shutil
import sqlite3
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class PackageVerification:
    ok: bool
    reason: str
    rendition_count: int
    segment_count: int


def verify_package_complete(published_dir: Path) -> PackageVerification:
    """A package is complete when top-level masters exist and every
    rendition playlist directory carries its init segment plus segments."""
    if not published_dir.is_dir():
        return PackageVerification(False, "published dir missing", 0, 0)
    masters = [
        p
        for p in published_dir.glob("master*.m3u8")
        if p.is_file() and p.stat().st_size > 0
    ]
    if not masters:
        return PackageVerification(False, "no top-level master playlist", 0, 0)
    package_dir = published_dir / "package"
    if not package_dir.is_dir():
        return PackageVerification(False, "package dir missing", 0, 0)
    renditions = 0
    segments = 0
    for playlist in sorted(package_dir.glob("*/playlist.m3u8")):
        rendition_dir = playlist.parent
        if not (rendition_dir / "init.mp4").is_file():
            return PackageVerification(
                False, f"missing init segment in {rendition_dir.name}", renditions, segments
            )
        segs = [
            p
            for p in rendition_dir.glob("seg-*.m4s")
            if p.is_file() and p.stat().st_size > 0
        ]
        if not segs:
            return PackageVerification(
                False, f"no media segments in {rendition_dir.name}", renditions, segments
            )
        renditions += 1
        segments += len(segs)
    if renditions == 0:
        return PackageVerification(False, "no rendition playlists", 0, 0)
    return PackageVerification(True, "ok", renditions, segments)


def summarize_video_intermediates(published_dir: Path) -> tuple[int, int]:
    """(file count, byte total) of the packaged-away MP4 intermediates."""
    video_dir = published_dir / "video"
    if not video_dir.is_dir():
        return (0, 0)
    count = 0
    total = 0
    for path in video_dir.rglob("*.mp4"):
        try:
            if path.is_file():
                count += 1
                total += path.stat().st_size
        except OSError:
            continue
    return (count, total)


def sweep_encode_scratch(version_dir: Path, *, dry_run: bool = True) -> dict[str, object]:
    """Delete new-pipeline scratch left by crashes/kills (HW-only, sequential).

    Removes (never touches served segments/playlists/thumbs/subs or the
    quality-search-results.json evidence cache):
    - ``quality-search/`` scratch (sample encodes are deleted in-stage on
      success AND failure, but a SIGKILL can strand them),
    - ``video/*/.segments-*/`` chunk dirs (encoder deletes in finally, but
      a kill mid-chunk strands them),
    - ``*.partial`` / ``.*.partial*`` files (encoder swaps atomically; a
      kill can leave them).
    Idempotent, best-effort, stdlib only. Returns files/bytes for logging.
    """
    files = 0
    total = 0
    targets: list[Path] = []
    if version_dir.is_dir():
        qs = version_dir / "quality-search"
        if qs.is_dir():
            targets.append(qs)
        for seg in version_dir.rglob(".segments-*"):
            try:
                if seg.is_dir():
                    targets.append(seg)
            except OSError:
                continue
        for pat in ("*.partial", ".*.partial*"):
            try:
                for p in version_dir.rglob(pat):
                    try:
                        if p.is_file():
                            files += 1
                            try:
                                total += p.stat().st_size
                            except OSError:
                                pass
                            if not dry_run:
                                try:
                                    p.unlink()
                                except OSError:
                                    pass
                    except OSError:
                        continue
            except OSError:
                continue
    for target in targets:
        try:
            for f in target.rglob("*"):
                try:
                    if f.is_file():
                        files += 1
                        try:
                            total += f.stat().st_size
                        except OSError:
                            pass
                except OSError:
                    continue
            if not dry_run:
                shutil.rmtree(target, ignore_errors=True)
        except OSError:
            continue
    return {"files": files, "bytes": total, "dry_run": dry_run}


def prune_video_intermediates(
    published_dir: Path, *, dry_run: bool = True
) -> dict[str, object]:
    """Verify the package, then delete (or report) the MP4 intermediates.

    Never deletes on verification failure. Idempotent: an already-pruned
    tree reports zero files and success.
    """
    verification = verify_package_complete(published_dir)
    count, total = summarize_video_intermediates(published_dir)
    if not verification.ok:
        return {
            "deleted": False,
            "reason": verification.reason,
            "files": count,
            "bytes": total,
            "dry_run": dry_run,
        }
    if count == 0:
        # Per-track packaging already retired the MP4s. Remove their small
        # encoder receipts only once the published package is verified.
        video_dir = published_dir / "video"
        if not dry_run and video_dir.is_dir() and not video_dir.is_symlink():
            for path in video_dir.glob("*/*.receipt"):
                if not path.parent.is_symlink():
                    path.unlink(missing_ok=True)
            for folder in [*video_dir.iterdir(), video_dir]:
                if folder.is_dir() and not folder.is_symlink() and not any(folder.iterdir()):
                    folder.rmdir()
        return {
            "deleted": False,
            "reason": "nothing to prune",
            "files": 0,
            "bytes": 0,
            "dry_run": dry_run,
        }
    if not dry_run:
        video_dir = published_dir / "video"
        try:
            shutil.rmtree(video_dir, ignore_errors=False)
        except OSError as exc:
            return {
                "deleted": False,
                "reason": f"remove failed: {exc}",
                "files": count,
                "bytes": total,
                "dry_run": dry_run,
            }
    return {
        "deleted": not dry_run,
        "reason": "ok",
        "files": count,
        "bytes": total,
        "dry_run": dry_run,
    }


def live_version_keys(db_path: Path) -> set[tuple[str, int]]:
    """(asset_id, version_number) pairs with a live (QUEUED/RUNNING) job."""
    if not db_path.is_file():
        return set()
    try:
        connection = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    except sqlite3.Error:
        return set()
    try:
        rows = connection.execute(
            "SELECT v.asset_id, v.version FROM asset_versions AS v "
            "JOIN processing_jobs AS j ON j.asset_version_id = v.id "
            "WHERE j.status IN ('QUEUED', 'RUNNING')"
        ).fetchall()
    except sqlite3.Error:
        return set()
    finally:
        connection.close()
    return {(str(asset_id), int(number)) for asset_id, number in rows}


def iter_published_dirs(library_root: Path) -> list[tuple[str, int, Path]]:
    """(asset_id, version_number, published_dir) for every version on disk."""
    assets_root = library_root / "assets"
    if not assets_root.is_dir():
        return []
    found: list[tuple[str, int, Path]] = []
    for asset_dir in sorted(assets_root.iterdir()):
        if not asset_dir.is_dir():
            continue
        versions_root = asset_dir / "versions"
        if not versions_root.is_dir():
            continue
        for version_dir in sorted(versions_root.iterdir()):
            if not version_dir.is_dir() or not version_dir.name.startswith("v"):
                continue
            try:
                number = int(version_dir.name[1:])
            except ValueError:
                continue
            published = version_dir / "published"
            if published.is_dir():
                found.append((asset_dir.name, number, published))
    return found


def _format_bytes(total: int) -> str:
    units = ("B", "KB", "MB", "GB", "TB")
    value = float(total)
    for unit in units:
        if value < 1024.0 or unit == units[-1]:
            return f"{value:.1f} {unit}"
        value /= 1024.0
    return f"{total} B"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Report (default) or delete (--apply) packaged-away "
        "video/*.mp4 intermediates. Package must verify complete first; "
        "versions with live jobs are always skipped."
    )
    parser.add_argument(
        "--library-root",
        type=Path,
        default=Path("cinema/library"),
        help="Library root (default: cinema/library relative to backend/).",
    )
    parser.add_argument(
        "--db-path",
        type=Path,
        default=None,
        help="cinema.db path (default: <library-root-parent>/cinema.db).",
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Actually delete. Without it, only report.",
    )
    args = parser.parse_args(argv)
    library_root = args.library_root.resolve()
    db_path = (
        args.db_path.resolve()
        if args.db_path is not None
        else library_root.parent / "cinema.db"
    )
    entries = iter_published_dirs(library_root)
    if not entries:
        print(f"no published versions under {library_root}")
        return 0
    live = live_version_keys(db_path)
    mode = "APPLY" if args.apply else "DRY RUN"
    total_files = 0
    total_bytes = 0
    print(f"[{mode}] {len(entries)} published version(s) under {library_root}")
    for asset_id, number, published in entries:
        if (asset_id, number) in live:
            print(f"  {asset_id} v{number:03d}: SKIPPED (live job)")
            continue
        result = prune_video_intermediates(published, dry_run=not args.apply)
        files = int(result["files"])
        size = int(result["bytes"])
        if files == 0:
            print(f"  {asset_id} v{number:03d}: {result['reason']}")
            continue
        marker = "DELETE" if result["deleted"] else "WOULD DELETE"
        print(
            f"  {asset_id} v{number:03d}: {marker} {files} file(s), "
            f"{_format_bytes(size)} ({result['reason']})"
        )
        total_files += files
        total_bytes += size
    print(
        f"[{mode}] {total_files} file(s), {_format_bytes(total_bytes)} "
        f"{'reclaimed' if args.apply else 'reclaimable'}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
