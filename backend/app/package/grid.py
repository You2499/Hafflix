"""Per-title segment grid: NTSC 23.976/29.97/59.94 need 6.006, integers need 6.0."""
from __future__ import annotations

def segment_grid_for_fps(fps: float | None, base: float = 6.0) -> float:
    if not fps or fps <= 0:
        return base
    for rate in (24000/1001, 30000/1001, 60000/1001):
        if abs(fps - rate) < 0.05:
            # 144 frames @23.976 = 6.006 exactly; keep GOP 2s + forced keys,
            # grid follows wall-clock multiples of the true frame.
            return round(base * fps / round(fps), 3) if round(fps) else base
    return base

def segment_grid_for_exact(expr: str | None, base: float = 6.0) -> float:
    if expr in ("24000/1001", "30000/1001", "60000/1001"):
        return 6.006
    return base
