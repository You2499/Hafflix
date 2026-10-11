from __future__ import annotations

import logging
from pathlib import Path
from PIL import Image

log = logging.getLogger(__name__)


def sample_keyframe_scenes(asset_dir: Path, max_frames: int = 6) -> list[Image.Image]:
    """Sample representative scene frames across the timeline for multimodal vision embedding.

    First tries trickplay sprite atlas sheets via thumbs.vtt.
    Falls back to poster and backdrop artwork if trickplay is not available.
    """
    frames: list[Image.Image] = []

    # Search for thumbs.vtt in published or version dirs
    vtt_candidates = list(asset_dir.glob("**/thumbnails/thumbs.vtt"))
    if vtt_candidates:
        vtt_file = vtt_candidates[0]
        thumbs_dir = vtt_file.parent

        cues: list[tuple[str, tuple[int, int, int, int]]] = []
        try:
            for line in vtt_file.read_text(encoding="utf-8", errors="replace").splitlines():
                if "#" in line and "xywh=" in line:
                    parts = line.strip().split("#xywh=")
                    if len(parts) == 2:
                        img_name = parts[0]
                        coords = tuple(int(x) for x in parts[1].split(","))
                        if len(coords) == 4:
                            cues.append((img_name, coords))
        except Exception as exc:
            log.warning("[VISION] Failed to read thumbs.vtt: %s", exc)

        if cues:
            # Pick evenly spaced scene moments (e.g. 10%, 25%, 50%, 75%, 90%)
            step = max(1, len(cues) // max_frames)
            indices = [min(i * step, len(cues) - 1) for i in range(max_frames)]
            indices = sorted(list(set(indices)))

            for idx in indices:
                img_name, (x, y, w, h) = cues[idx]
                atlas_path = thumbs_dir / img_name
                if atlas_path.is_file():
                    try:
                        with Image.open(atlas_path) as atlas:
                            crop = atlas.crop((x, y, x + w, y + h)).convert("RGB")
                            frames.append(crop)
                    except Exception as e:
                        log.debug("[VISION] Error cropping frame %s: %s", img_name, e)

    if len(frames) >= 2:
        return frames

    # Fallback to artwork on disk
    artwork_candidates = [
        asset_dir / "poster_custom.webp",
        asset_dir / "title-treatment-source.webp",
    ] + list(asset_dir.glob("**/thumbnails/poster.webp"))

    for p in artwork_candidates:
        if p.is_file():
            try:
                with Image.open(p) as img:
                    frames.append(img.convert("RGB"))
            except Exception:
                pass

    return frames[:max_frames]
