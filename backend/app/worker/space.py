"""Additional free space for the current job, with one-track packaging."""

from __future__ import annotations

import math
import shutil
from dataclasses import dataclass, field
from pathlib import Path

from sqlalchemy import select

from app.db import AssetVersion, AudioRendition, VideoRendition

GIB = 1024**3


@dataclass
class SpaceBudget:
    root: Path
    remaining: dict[str, int]
    largest_raw: int = 0
    shared: set[str] = field(default_factory=set)
    chunks: dict[str, Path] = field(default_factory=dict)

    def required(self) -> int:
        # Free space already excludes the source, previous publication,
        # completed inputs and all other files on the volume. During a
        # parallel HD join both encoders can hold a second copy.
        copies = sorted(
            (self.remaining[k] for k in self.shared if k in self.remaining), reverse=True
        )
        overlap = max(self.largest_raw, max(self.remaining.values(), default=0), sum(copies[:2]))
        # Checkpoint files already consume space on this volume. Only credit
        # completed chunks, never the in-flight partial or a finished track.
        credit = 0
        for key, directory in self.chunks.items():
            if key not in self.remaining:
                continue
            present = 0
            for path in directory.glob("chunk-*.mp4"):
                try:
                    if path.is_file() and not path.is_symlink():
                        present += path.stat().st_size
                except FileNotFoundError:
                    # A parallel join can release its chunks during this scan.
                    continue
            credit += min(present, self.remaining[key])
        return math.ceil((sum(self.remaining.values()) + overlap) * 1.03) + 512 * 1024**2 - credit

    def check(self, context) -> None:
        free = shutil.disk_usage(self.root).free
        required = self.required()
        summary = f"estimated additional {required / GIB:.2f} GiB, {free / GIB:.2f} GiB free"
        context.log(f"[VIDEO] Space check including packaging and reserve, {summary}", "INFO")
        if free < required:
            raise RuntimeError(f"No space left on device for the remaining ladder, {summary}")

    def completed(self, key: str, size: int) -> None:
        self.remaining.pop(key, None)
        self.largest_raw = max(self.largest_raw, size)


def video_space_budget(context, version, rows, pending, search, seconds, root):
    previous = context.session.execute(
        select(VideoRendition)
        .join(AssetVersion)
        .where(
            AssetVersion.source_sha256 == version.source_sha256,
            AssetVersion.status == "PUBLISHED",
            VideoRendition.ready.is_(True),
        )
    ).scalars()
    actual = {(v.codec, v.width, v.height): v.average_bitrate_bps for v in previous}
    budget = SpaceBudget(
        root, {}, shared={row.id for row in rows if row.width <= 1920 and row.height <= 1080}
    )
    for row in rows:
        path = Path(row.path)
        if row.id in pending:
            prior = actual.get((row.codec, row.width, row.height))
            measured = search.get(row.id, {}).get("sample_bps")
            # Prefer a complete prior encode to search samples biased toward
            # the hardest scenes. Do not use the ceiling as the expected rate.
            rate = prior or measured or row.bitrate_bps
            budget.remaining[row.id] = math.ceil(seconds * rate / 8)
            budget.chunks[row.id] = path.parent / f".segments-{row.codec}-{row.width}x{row.height}"
        elif path.suffix != ".m3u8" and path.is_file():
            budget.completed(row.id, path.stat().st_size)
    for audio in context.session.scalars(
        select(AudioRendition).where(AudioRendition.asset_version_id == version.id)
    ):
        path = Path(audio.path)
        if audio.ready and path.is_file():
            if path.suffix != ".m3u8":
                budget.completed(audio.id, path.stat().st_size)
        else:
            budget.remaining[audio.id] = math.ceil(seconds * audio.bitrate_bps / 8)
    return budget
