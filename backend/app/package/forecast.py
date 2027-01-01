"""Optional, cached VOD download budgets for the authenticated master request."""

import json
import math
import re
import stat
from functools import lru_cache
from pathlib import Path

from app.package.hls import playlist_attributes


def _segments(root: Path, uri: str):
    if not re.fullmatch(r"package/[a-zA-Z0-9_-]+/playlist\.m3u8", uri):
        raise ValueError("Not a local track")
    playlist = root / uri
    if playlist.resolve() != playlist:
        raise ValueError("Track links are not supported")
    duration = None
    for line in playlist.read_text().splitlines():
        if line.startswith("#EXTINF:"):
            duration = float(line.partition(":")[2].split(",")[0])
        elif line and not line.startswith("#"):
            if (
                not re.fullmatch(r"[a-zA-Z0-9_-]+\.m4s", line)
                or not duration
                or not 0 < duration <= 60
            ):
                raise ValueError("Invalid VOD fragment")
            media = (playlist.parent / line).lstat()
            if not stat.S_ISREG(media.st_mode) or not media.st_size:
                raise ValueError("Invalid media")
            yield duration, media.st_size
            duration = None


@lru_cache(maxsize=24)
def _forecast(root: Path, master: bytes, revision: tuple[int, int]) -> bytes:
    # Published versions are immutable. Replacing a master invalidates the cache.
    lines = master.decode().splitlines()
    audio: dict[str, float] = {}
    for line in lines:
        if line.startswith("#EXT-X-MEDIA:TYPE=AUDIO,"):
            attrs = playlist_attributes(line)
            group = attrs["GROUP-ID"]
            peak = max(size / seconds for seconds, size in _segments(root, attrs["URI"]))
            audio[group] = max(peak, audio.get(group, 0))
    notes = []
    for i, line in enumerate(lines):
        if not line.startswith("#EXT-X-STREAM-INF:"):
            continue
        attrs = playlist_attributes(line)
        reserve = audio[attrs["AUDIO"]] if "AUDIO" in attrs else 0
        uri = lines[i + 1]
        pairs = []
        elapsed = 0.0
        for duration, size in _segments(root, uri):
            elapsed += duration
            # Cumulative end times prevent rounding drift. Reserve the busiest
            # audio option even after a stereo/surround switch mid-download.
            pairs.extend((round(elapsed * 1000), math.ceil((size + duration * reserve) / 1024)))
            if len(pairs) > 40000:
                raise ValueError("Track too long for inline forecast")
        if pairs:
            notes.append(f"#VOD-BUDGET:{uri}:" + json.dumps(pairs, separators=(",", ":")))
    return ("\n".join(notes) + "\n").encode()


def with_forecast(path: Path, master: bytes) -> bytes:
    try:
        metadata = path.stat()
        notes = _forecast(path.parent.resolve(), master, (metadata.st_ino, metadata.st_mtime_ns))
        if len(notes) <= 256 * 1024:
            return master.rstrip(b"\r\n") + b"\n" + notes
    except (OSError, ValueError, KeyError, IndexError, OverflowError):
        pass  # External and older layouts can still use the standard HLS rates.
    return master
