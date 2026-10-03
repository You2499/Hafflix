from __future__ import annotations

import ctypes
import os
import re
import shutil
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import select

from app.db import Asset, SessionLocal, SourceFile
from app.ingest.validation import SUBTITLE_EXTENSIONS, VIDEO_EXTENSIONS
from app.media.probe import probe_file


def apfs_clone_file(src: Path | str, dst: Path | str) -> bool:
    """Clone a file using APFS Copy-on-Write (clonefile syscall on macOS Darwin).

    Execution time: < 1ms, physical bytes written: 0.
    Falls back cleanly to hardlink or copy2 if not on APFS or different volume.
    """
    src_path = Path(src).resolve()
    dst_path = Path(dst).resolve()

    if not src_path.exists():
        raise FileNotFoundError(f"Source file does not exist: {src_path}")

    if dst_path.exists():
        dst_path.unlink()
    else:
        dst_path.parent.mkdir(parents=True, exist_ok=True)

    src_str = str(src_path)
    dst_str = str(dst_path)

    # 1. Try macOS Darwin libc.clonefile
    try:
        libc = ctypes.cdll.LoadLibrary("/usr/lib/libSystem.B.dylib")
        clonefile = libc.clonefile
        clonefile.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
        clonefile.restype = ctypes.c_int

        ret = clonefile(src_str.encode("utf-8"), dst_str.encode("utf-8"), 0)
        if ret == 0:
            return True
    except Exception:
        pass

    # 2. Try hardlink (same filesystem zero I/O)
    try:
        os.link(src_str, dst_str)
        return True
    except Exception:
        pass

    # 3. Fallback to copy2
    shutil.copy2(src_str, dst_str)
    return False


def parse_title_and_year_from_filename(filename: str) -> tuple[str, int | None]:
    """Transform messy torrent/scene filenames into a clean human movie title and release year.

    E.g. 'Project.Hail.Mary.2026.2160p.4K.WEB.x265.10bit.AAC5.1-_YTS.BZ_.mkv' -> ('Project Hail Mary', 2026)
    """
    stem = Path(filename).stem
    # 1. Check for (YYYY) in parens
    year: int | None = None
    paren_year_match = re.search(r"\((\d{4})\)", stem)
    if paren_year_match:
        try:
            val = int(paren_year_match.group(1))
            if 1900 <= val <= 2100:
                year = val
        except ValueError:
            pass

    # Remove bracketed release info: [YTS.BZ], (2026), etc.
    cleaned = re.sub(r"\[.*?\]|\(.*?\)|-_.*?_-|_\w+_", " ", stem)
    # Split on release technical tokens
    tokens_to_stop = {
        "2160p", "1440p", "1080p", "720p", "480p", "4k", "uhd", "web", "web-dl",
        "bluray", "brrip", "remux", "x264", "x265", "hevc", "avc", "10bit", "8bit",
        "dts", "aac", "ddp", "ddp5", "atmos", "hdr", "dv", "dovi", "yts",
    }
    parts = re.split(r"[\.\s_\-]+", cleaned)
    title_parts: list[str] = []

    for part in parts:
        if not part:
            continue
        p_lower = part.lower()
        if re.match(r"^(19\d{2}|20\d{2})$", part):
            if year is None:
                try:
                    val = int(part)
                    if 1900 <= val <= 2100:
                        year = val
                except ValueError:
                    pass
            break
        if p_lower in tokens_to_stop:
            break
        title_parts.append(part)

    title = " ".join(title_parts).strip()
    if not title:
        title = stem.replace(".", " ").replace("_", " ").strip()
    if year:
        # Strip any standalone occurrence of the year from the title
        title = re.sub(rf"\b{year}\b", "", title).strip()
        title = re.sub(r"\(\s*\)", "", title).strip()

    title = re.sub(r"\s+", " ", title).strip(" -_")
    clean = title.title() if title.islower() else title
    return clean, year


def clean_title_from_filename(filename: str) -> str:
    """Return clean human movie title without year."""
    return parse_title_and_year_from_filename(filename)[0]


IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}


@dataclass
class LocalFileCandidate:
    filename: str
    relative_path: str
    size_bytes: int
    size_formatted: str
    modified_epoch: float
    modified_iso: str
    clean_title: str
    detected_year: int | None = None
    companion_subtitle: str | None = None
    companion_poster: str | None = None
    all_subtitles_found: list[str] = field(default_factory=list)
    already_ingested: bool = False
    ingested_asset_id: str | None = None
    media_info: dict[str, Any] | None = None


def format_bytes(bytes_count: int) -> str:
    if bytes_count >= 1024 * 1024 * 1024:
        return f"{bytes_count / (1024 * 1024 * 1024):.2f} GB"
    if bytes_count >= 1024 * 1024:
        return f"{bytes_count / (1024 * 1024):.1f} MB"
    return f"{bytes_count / 1024:.0f} KB"


def discover_input_files(input_dir: Path) -> list[LocalFileCandidate]:
    resolved_root = input_dir.resolve()
    if not resolved_root.exists() or not resolved_root.is_dir():
        return []

    # 1. Discover all candidate video files, subtitle files, and image files in input_dir
    video_files: list[Path] = []
    subtitle_files: list[Path] = []
    image_files: list[Path] = []

    for entry in sorted(resolved_root.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
        if entry.name.startswith("."):
            continue
        if entry.is_file():
            ext = entry.suffix.lower()
            if ext in VIDEO_EXTENSIONS:
                video_files.append(entry)
            elif ext in SUBTITLE_EXTENSIONS:
                subtitle_files.append(entry)
            elif ext in IMAGE_EXTENSIONS:
                image_files.append(entry)

    # 2. Check existing assets in DB to mark already_ingested
    known_sources: dict[str, str] = {}  # original_name -> asset_id
    known_sizes: dict[int, str] = {}  # size_bytes -> asset_id
    with SessionLocal() as session:
        for sf in session.scalars(select(SourceFile)).all():
            known_sources[sf.original_name] = sf.asset_version_id
            known_sizes[sf.size_bytes] = sf.asset_version_id

    candidates: list[LocalFileCandidate] = []
    all_sub_names = [sub.name for sub in subtitle_files]

    for video_file in video_files:
        st = video_file.stat()
        file_size = st.st_size
        stem = video_file.stem.lower()

        # Find best companion subtitle matching stem
        companion: str | None = None
        matching_subs: list[str] = []
        for sub in subtitle_files:
            sub_stem = sub.stem.lower()
            if sub_stem == stem or sub_stem.startswith(stem) or stem.startswith(sub_stem):
                matching_subs.append(sub.name)
                if companion is None:
                    companion = sub.name

        # Find best companion poster image matching stem or named poster/cover
        companion_poster: str | None = None
        for img in image_files:
            img_stem = img.stem.lower()
            if img_stem == stem or img_stem.startswith(stem) or stem.startswith(img_stem):
                companion_poster = img.name
                break
        if not companion_poster:
            for img in image_files:
                img_stem = img.stem.lower()
                if img_stem in {"poster", "cover", "folder"}:
                    companion_poster = img.name
                    break

        already_ingested = video_file.name in known_sources or file_size in known_sizes
        asset_id = known_sources.get(video_file.name) or known_sizes.get(file_size)

        # Quick probe of duration and format if possible
        info: dict[str, Any] | None = None
        try:
            probe = probe_file(video_file)
            info = {
                "duration_seconds": probe.duration_seconds,
                "width": probe.video.width,
                "height": probe.video.height,
                "fps": probe.video.fps,
                "video_codec": probe.video.video_codec,
                "hdr": probe.video.hdr,
                "dolby_vision": probe.video.dolby_vision,
                "audio_tracks": [
                    {
                        "codec": a.codec,
                        "channels": a.channels,
                        "channel_layout": a.channel_layout,
                        "language": a.language,
                    }
                    for a in probe.audio
                ],
                "embedded_subtitles": [
                    {"codec": s.codec, "language": s.language, "title": s.title}
                    for s in probe.subtitles
                ],
            }
        except Exception:
            pass

        parsed_title, parsed_year = parse_title_and_year_from_filename(video_file.name)
        candidates.append(
            LocalFileCandidate(
                filename=video_file.name,
                relative_path=str(video_file.relative_to(resolved_root)),
                size_bytes=file_size,
                size_formatted=format_bytes(file_size),
                modified_epoch=st.st_mtime,
                modified_iso=datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
                clean_title=parsed_title,
                detected_year=parsed_year,
                companion_subtitle=companion,
                companion_poster=companion_poster,
                all_subtitles_found=matching_subs or all_sub_names,
                already_ingested=already_ingested,
                ingested_asset_id=asset_id,
                media_info=info,
            )
        )

    return candidates
