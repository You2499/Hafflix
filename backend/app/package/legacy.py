"""Correct generated pre-receipt HLS master metadata without changing the release on disk."""
from __future__ import annotations

import re
from functools import lru_cache
from pathlib import Path

from app.package.bandwidth import measure_variant_bitrates
from app.package.hls import measured_codecs, playlist_attributes


def corrected_master(path: Path) -> bytes | None:
    """Only the original, local AVC/HEVC layout is eligible for repair."""
    if not re.fullmatch(r"master(?:-[a-z0-9-]+)?\.m3u8", path.name):
        return None
    try:
        if (path.parent / "package" / ".inputs").exists():
            return None
        stat = path.stat()
        return _render(path, stat.st_ino, stat.st_mtime_ns)
    except (OSError, ValueError, KeyError, IndexError):
        # An unknown manifest format must still be served unchanged.
        return None


@lru_cache(maxsize=32)
def _render(path: Path, inode: int, mtime: int) -> bytes | None:
    package = path.parent / "package"

    def track(uri: str) -> tuple[Path, int, int]:
        match = re.fullmatch(r"package/([a-zA-Z0-9_-]+)/playlist\.m3u8", uri)
        if not match:
            raise ValueError("Unexpected rendition path")
        name = match[1]
        folder = package / name
        if folder.resolve() != folder:
            raise ValueError("Unexpected rendition link")
        rates = measure_variant_bitrates(package, name)
        if rates is None:
            raise ValueError("Missing rendition")
        return folder, *rates

    lines = path.read_text(encoding="utf-8").splitlines()
    groups: dict[str, tuple[int, int]] = {}
    for line in lines:
        if not line.startswith("#EXT-X-MEDIA:TYPE=AUDIO,"):
            continue
        attrs = playlist_attributes(line)
        _, peak, average = track(attrs["URI"])
        key = attrs["GROUP-ID"]
        high, mean = groups.get(key, (0, 0))
        groups[key] = max(high, peak), max(mean, average)
    changed = False
    for i, line in enumerate(lines):
        if not line.startswith("#EXT-X-STREAM-INF:"):
            continue
        attrs = playlist_attributes(line)
        codec = attrs["CODECS"].split(",")[0]
        if not codec.startswith(("hvc1.", "avc1.")) or "SUPPLEMENTAL-CODECS" in attrs:
            return None
        folder, peak, average = track(lines[i + 1])
        measured = measured_codecs(folder / "init.mp4")
        if measured[:5] != codec[:5]:
            return None
        a_peak, a_average = groups[attrs["AUDIO"]] if "AUDIO" in attrs else (0, 0)
        line = line.replace(f'CODECS="{codec}', f'CODECS="{measured}', 1)
        line = re.sub(r"(?<=[:,])BANDWIDTH=\d+", f"BANDWIDTH={peak + a_peak}", line)
        line = re.sub(r"(?<=,)AVERAGE-BANDWIDTH=\d+", f"AVERAGE-BANDWIDTH={average + a_average}", line)
        changed |= line != lines[i]
        lines[i] = line
    return ("\n".join(lines) + "\n").encode() if changed else None
