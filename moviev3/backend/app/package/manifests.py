from __future__ import annotations

from dataclasses import dataclass
from itertools import pairwise


@dataclass(frozen=True)
class HlsRendition:
    uri: str
    bandwidth: int
    width: int
    height: int
    codecs: str
    frame_rate: float
    audio_group: str


@dataclass(frozen=True)
class HlsMaster:
    uri: str
    renditions: tuple[HlsRendition, ...]
    audio_uri: str
    subtitle_uri: str | None

    def validate(self) -> None:
        if not self.renditions:
            raise ValueError("HLS master requires at least one video rendition")
        heights = [item.height for item in self.renditions]
        if heights != sorted(heights):
            raise ValueError("HLS renditions must be ordered by ascending height")
        bandwidths = [item.bandwidth for item in self.renditions]
        if any(current <= previous for previous, current in pairwise(bandwidths)):
            raise ValueError("HLS rendition bandwidth must be strictly increasing")
        if len(self.renditions) > 1 and all(item.height == heights[0] for item in self.renditions):
            raise ValueError("multiple renditions must represent distinct delivery qualities")
