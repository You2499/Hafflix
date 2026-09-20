from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np
from PIL import Image


@dataclass(frozen=True)
class TitleBand:
    """Candidate title-treatment region, normalized 0..1 coordinates."""

    x: float
    y: float
    w: float
    h: float
    score: float
    method: str


def _clamp01(value: float) -> float:
    return min(1.0, max(0.0, value))


def detect_title_bands(image_path: Path, limit: int = 3) -> tuple[TitleBand, ...]:
    """Propose title-treatment bands in a vertical poster.

    Combines MSER line structure with large bright connected components and
    ranks compact, wide, glyph-dense bands. Returns up to ``limit``
    candidates — the caller (admin UI) picks and adjusts; full automation
    would misfire on face-heavy key art.
    """
    img = cv2.imread(str(image_path))
    if img is None:
        raise ValueError(f"unable to read image: {image_path}")
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    h_total, w_total = gray.shape
    edges = cv2.Canny(gray, 60, 180)

    mser = cv2.MSER_create(5, 60, 14400, 0.25, 0.2, 200, 1.01, 0.003, 5)
    _, boxes = mser.detectRegions(gray)
    regions: list[tuple[int, int, int, int]] = []
    for (x, y, w, h) in boxes:
        x, y, w, h = int(x), int(y), int(w), int(h)
        if h < 12 or h > h_total * 0.4 or w < 8 or w * h < 400:
            continue
        if w / max(1, h) > 12:
            continue
        regions.append((x, y, w, h))

    _, binary = cv2.threshold(gray, 150, 255, cv2.THRESH_BINARY)
    count, _, stats, _ = cv2.connectedComponentsWithStats(binary, 8)
    glyphs: list[tuple[int, int, int, int, int]] = []
    for i in range(1, count):
        x, y, w, h, area = (int(v) for v in stats[i])
        if area < 0.0015 * h_total * w_total or area > 0.12 * h_total * w_total:
            continue
        if h < h_total * 0.04 or h > h_total * 0.35:
            continue
        glyphs.append((x, y, w, h, area))

    cands: list[tuple[float, int, int, int, int, str]] = []
    for bh in (int(h_total * 0.10), int(h_total * 0.16), int(h_total * 0.24)):
        step = max(1, bh // 4)
        for top in range(0, h_total - bh, step):
            inside_r = [(x, y, w, h) for (x, y, w, h) in regions if y < top + bh and y + h > top]
            inside_g = [(x, y, w, h, a) for (x, y, w, h, a) in glyphs if y < top + bh and y + h > top]
            # A title is plural glyphs on a line: single-glyph bands fall
            # back to MSER-only evidence at a steep discount.
            glyph_weight = 1.0 if len(inside_g) >= 2 else 0.0
            if not inside_r and glyph_weight == 0.0:
                continue
            xs = [x for (x, _y, _w, *_r) in inside_r] + [x for (x, *_r) in inside_g]
            xe = [x + w for (x, _y, w, *_r) in inside_r] + [x + w for (x, _y, w, *_r) in inside_g]
            x0, x1 = min(xs), max(xe)
            if (x1 - x0) / w_total < 0.35:
                continue
            # Baseline alignment: title glyph bottoms sit on one line.
            bottoms = sorted(
                [y + h for (_x, y, _w, h) in inside_r] + [y + h for (_x, y, _w, _h, _a) in inside_g]
            )
            median_base = bottoms[len(bottoms) // 2]
            aligned = sum(1 for b in bottoms if abs(b - median_base) < 0.03 * h_total) / len(bottoms)
            band_edges = edges[top : top + bh, max(0, x0 - 10) : min(w_total, x1 + 10)]
            edge_density = float((band_edges > 0).mean())
            area = sum(w * h for (_x, _y, w, h) in inside_r) + sum(a for (*_r, a) in inside_g)
            compact = area / max(1, (x1 - x0) * bh)
            # Glyph fill: title letterforms are TALL relative to their band
            # (they fill it); clutter fragments do not. Tallest glyph wins
            # extra weight: display type dwarfs incidental text.
            tallmax = (
                max(h for (_x, _y, _w, h, _a) in inside_g) / bh if inside_g else 0.0
            )
            fill = (
                sum(h for (_x, _y, _w, h, _a) in inside_g) / max(1, len(inside_g) * bh)
                if inside_g
                else 0.3
            )
            # Height uniformity: a title is a few similarly-sized giants;
            # clutter is a jumble of mixed sizes.
            heights = sorted(h for (_x, _y, _w, h, _a) in inside_g)
            uniformity = 1.0
            if len(heights) >= 2:
                mean_h = sum(heights) / len(heights)
                variance = sum((h - mean_h) ** 2 for h in heights) / len(heights)
                uniformity = 1.0 / (1.0 + (variance**0.5) / max(1.0, mean_h))
            score = (
                compact
                * aligned
                * (0.5 + min(edge_density * 4.0, 1.0))
                * (1.0 + min(len(inside_g), 6) * 0.15)
                * (1.0 if glyph_weight else 0.35)
                * (0.5 + min(fill, 1.0))
                * (0.7 + 0.6 * min(tallmax, 1.2))
                * (0.6 + 0.4 * uniformity)
            )
            method = "glyphs+mser" if inside_g and inside_r else ("glyphs" if inside_g else "mser")
            cands.append((score, top, bh, x0, x1, method))

    cands.sort(key=lambda c: -c[0])
    # Anchor candidate: the tallest glyph cluster in the bottom 40% almost
    # always IS the title treatment on key art (display type dwarfs all).
    # It is guaranteed a slot below even if clutter outscores it — the
    # admin still picks, but the title is never missing from the ballot.
    anchor: tuple[float, int, int, int, int, str] | None = None
    low_glyphs = [
        (x, y, w, h, a)
        for (x, y, w, h, a) in glyphs
        if y + h / 2 > h_total * 0.60 and h > h_total * 0.07
    ]
    if len(low_glyphs) >= 2:
        low_glyphs.sort(key=lambda g: g[0])
        tallest = max(g[3] for g in low_glyphs)
        # Title glyphs share one size: drop stragglers under 70% of the
        # tallest before clustering, so food labels and texture never
        # stretch the box.
        low_glyphs = [g for g in low_glyphs if g[3] >= tallest * 0.7]
    if len(low_glyphs) >= 2:
        low_glyphs.sort(key=lambda g: g[0])
        groups: list[list[tuple[int, int, int, int, int]]] = [[low_glyphs[0]]]
        for g in low_glyphs[1:]:
            if g[0] - (groups[-1][-1][0] + groups[-1][-1][2]) < w_total * 0.08:
                groups[-1].append(g)
            else:
                groups.append([g])
        groups.sort(key=lambda gr: -sum(g[4] for g in gr))
        cluster = groups[0]
        ax0 = min(g[0] for g in cluster)
        ax1 = max(g[0] + g[2] for g in cluster)
        atop = min(g[1] for g in cluster)
        abot = max(g[1] + g[3] for g in cluster)
        anchor = (0.0, atop, abot - atop, ax0, ax1, "anchor")
    # One winner per vertical third: title treatments live at the top or
    # bottom of key art while faces/clutter dominate the middle. Zonal
    # diversity guarantees the real title reaches the admin even when the
    # middle outscores it — the human picks, the machine only proposes.
    zones: dict[str, list[tuple[float, int, int, int, int, str]]] = {
        "top": [], "mid": [], "bottom": [],
    }
    for cand in cands:
        _, top, bh, _, _, _ = cand
        center = (top + bh / 2) / h_total
        zone = "top" if center < 1 / 3 else ("bottom" if center > 2 / 3 else "mid")
        zones[zone].append(cand)
    picked: list[tuple[float, int, int, int, int, str]] = []
    for zone in ("bottom", "top", "mid"):
        for cand in zones[zone]:
            _, top, bh, _, _, _ = cand
            if all(abs(top - p[1]) > bh // 2 for p in picked):
                picked.append(cand)
                break
        if len(picked) >= limit:
            break
    if anchor is not None:
        _, atop, abh, ax0, ax1, _ = anchor
        replaced = False
        for i, p in enumerate(picked):
            if not (atop + abh < p[1] or atop > p[1] + p[2]):
                picked[i] = anchor
                replaced = True
                break
        if not replaced:
            if len(picked) >= limit:
                picked.pop()
            picked.insert(0, anchor)

    bands = [
        TitleBand(
            x=_clamp01((x0 - 12) / w_total),
            y=_clamp01((top - 8) / h_total),
            w=_clamp01((x1 - x0 + 24) / w_total),
            h=_clamp01((bh + 16) / h_total),
            score=round(score, 4),
            method=method,
        )
        for (score, top, bh, x0, x1, method) in picked
    ]
    return tuple(bands)


def extract_title(
    image_path: Path,
    bbox: tuple[float, float, float, float],
    mode: str = "keyed",
    feather: int = 1,
    threshold: int | None = None,
) -> Image.Image:
    """Cut a title treatment out of a poster region.

    ``mode="keyed"`` builds alpha from distance to the region's border
    color (works for light-on-dark AND dark-on-light lettering);
    ``mode="flat"`` returns the plain crop. ``threshold`` optionally
    overrides the automatic midpoint; ``feather`` softens edges in px.
    """
    if mode not in {"keyed", "flat"}:
        raise ValueError("mode must be 'keyed' or 'flat'")
    img = cv2.imread(str(image_path), cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError(f"unable to read image: {image_path}")
    h_total, w_total = img.shape[:2]
    x = int(bbox[0] * w_total)
    y = int(bbox[1] * h_total)
    w = int(bbox[2] * w_total)
    h = int(bbox[3] * h_total)
    x, y = max(0, x), max(0, y)
    w, h = min(w, w_total - x), min(h, h_total - y)
    if w <= 0 or h <= 0:
        raise ValueError("title region is empty")
    crop = img[y : y + h, x : x + w]
    if mode == "flat":
        return Image.fromarray(cv2.cvtColor(crop, cv2.COLOR_BGR2RGB))

    border = np.concatenate(
        [
            crop[0, :, :].reshape(-1, 3),
            crop[-1, :, :].reshape(-1, 3),
            crop[:, 0, :].reshape(-1, 3),
            crop[:, -1, :].reshape(-1, 3),
        ]
    ).astype(np.float32)
    background = np.median(border, axis=0)
    pixels = crop.astype(np.float32)
    distance = np.linalg.norm(pixels - background, axis=2)
    if threshold is not None:
        midpoint = float(threshold)
    else:
        # Otsu split of the distance histogram: separates the background
        # cluster from the lettering cluster whatever their proportions
        # (a median would land inside the letters on type-heavy bands).
        hist, edges = np.histogram(distance, bins=64)
        total = hist.sum()
        best_var, midpoint = -1.0, float(np.median(distance))
        sum_all = float((hist * np.arange(64)).sum())
        sum_bg = 0.0
        count_bg = 0
        for i in range(64):
            count_bg += hist[i]
            if count_bg == 0 or count_bg == total:
                continue
            sum_bg += hist[i] * i
            mean_bg = sum_bg / count_bg
            mean_fg = (sum_all - sum_bg) / (total - count_bg)
            between = count_bg * (total - count_bg) * (mean_bg - mean_fg) ** 2
            if between > best_var:
                best_var = between
                midpoint = float(edges[i])
    span = max(1.0, float(np.percentile(distance, 95) - np.percentile(distance, 5)))
    alpha = np.clip((distance - (midpoint - span * 0.25)) / (span * 0.5), 0.0, 1.0)
    if feather > 0:
        k = feather * 2 + 1
        alpha = cv2.GaussianBlur(alpha, (k, k), 0)
    rgba = np.dstack(
        [cv2.cvtColor(crop, cv2.COLOR_BGR2RGB), (alpha * 255).astype(np.uint8)]
    )
    return Image.fromarray(rgba, mode="RGBA")
