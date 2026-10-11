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


def _border_tones(border: np.ndarray, tones: int = 3) -> np.ndarray:
    """Dominant backdrop tones sampled from the crop border.

    A single global tone misfires on gradient/smoky backdrops (the Otsu
    split then separates texture against texture and washes survive as
    "lettering"). Clustering the border into a few tones and keying
    distance-to-nearest keeps gradients fully transparent. Falls back to
    the single quantized mode on degenerate borders.
    """
    data = border.reshape(-1, 3).astype(np.float32)
    coarse = (data // 16).astype(np.int32)
    distinct = np.unique(coarse, axis=0)
    k = int(min(max(1, tones), len(distinct)))
    if k <= 1 or len(data) < k * 4:
        keys = coarse[:, 0] * 256 + coarse[:, 1] * 16 + coarse[:, 2]
        mode_key = int(np.bincount(keys).argmax())
        return border[keys == mode_key].mean(axis=0, keepdims=True).astype(np.float32)
    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 12, 1.0)
    _, _, centers = cv2.kmeans(data, k, None, criteria, 2, cv2.KMEANS_PP_CENTERS)
    return np.asarray(centers, dtype=np.float32)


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

    def _collect(binary_img: np.ndarray) -> list[tuple[int, int, int, int, int]]:
        found: list[tuple[int, int, int, int, int]] = []
        n, _, st, _ = cv2.connectedComponentsWithStats(binary_img, 8)
        for i in range(1, n):
            x, y, w, h, area = (int(v) for v in st[i])
            if area < 0.0015 * h_total * w_total or area > 0.12 * h_total * w_total:
                continue
            if h < h_total * 0.04 or h > h_total * 0.35:
                continue
            found.append((x, y, w, h, area))
        return found

    def _iou(a: tuple[int, int, int, int, int], b: tuple[int, int, int, int, int]) -> float:
        ax0, ay0, aw, ah = a[0], a[1], a[2], a[3]
        bx0, by0, bw, bh = b[0], b[1], b[2], b[3]
        ix0, iy0 = max(ax0, bx0), max(ay0, by0)
        ix1, iy1 = min(ax0 + aw, bx0 + bw), min(ay0 + ah, by0 + bh)
        inter = max(0, ix1 - ix0) * max(0, iy1 - iy0)
        union = aw * ah + bw * bh - inter
        return inter / union if union > 0 else 0.0

    # Dark-on-light lettering (and mid-tone weathered type the global
    # bright threshold misses): inverted global pass plus local adaptive
    # passes in both polarities, so text is found whatever the local
    # background. Duplicates of bright-pass boxes are merged by overlap.
    _, dark_binary = cv2.threshold(gray, 110, 255, cv2.THRESH_BINARY_INV)
    block = max(3, (h_total // 12) | 1)
    adapt_bright = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, block, -4
    )
    adapt_dark = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, block, -4
    )
    for extra in (
        _collect(dark_binary) + _collect(adapt_bright) + _collect(adapt_dark)
    ):
        if all(_iou(extra, g) < 0.6 for g in glyphs):
            glyphs.append(extra)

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
            # Credit-block penalty: a dense swarm of tiny glyphs (billing
            # block, taglines) outscores real titles on raw density. Titles
            # are a FEW giants; discount swarms steeply but keep them
            # proposable so the admin still sees the option. Swarms arrive
            # via connected glyphs AND via MSER fragments (small billing
            # type passes MSER's tiny height floor but not the glyph one).
            credit_penalty = 1.0
            if len(inside_g) >= 10:
                median_h = heights[len(heights) // 2]
                if median_h < h_total * 0.045:
                    credit_penalty = 0.22
            if credit_penalty == 1.0 and len(inside_r) + len(inside_g) >= 25:
                frag_h = sorted(
                    [h for (_x, _y, _w, h) in inside_r]
                    + [h for (_x, _y, _w, h, _a) in inside_g]
                )
                if frag_h[len(frag_h) // 2] < h_total * 0.03:
                    credit_penalty = 0.22
            score = (
                compact
                * aligned
                * (0.5 + min(edge_density * 4.0, 1.0))
                * (1.0 + min(len(inside_g), 6) * 0.15)
                * (1.0 if glyph_weight else 0.35)
                * (0.5 + min(fill, 1.0))
                * (0.7 + 0.6 * min(tallmax, 1.2))
                * (0.6 + 0.4 * uniformity)
                * credit_penalty
            )
            method = "glyphs+mser" if inside_g and inside_r else ("glyphs" if inside_g else "mser")
            cands.append((score, top, bh, x0, x1, method))

    cands.sort(key=lambda c: -c[0])
    # Anchor candidates: the tallest glyph cluster in the bottom 40% almost
    # always IS the title treatment on key art (display type dwarfs all) —
    # and the same holds for the top 35%, where many posters set the title.
    # Each anchor is guaranteed a ballot slot below even if clutter
    # outscores it — the admin still picks, but the title is never missing.
    def _anchor(pool: list[tuple[int, int, int, int, int]]) -> (
        tuple[float, int, int, int, int, str] | None
    ):
        if len(pool) < 2:
            return None
        pool = sorted(pool, key=lambda g: g[0])
        tallest = max(g[3] for g in pool)
        # Title glyphs share one size: drop stragglers under 70% of the
        # tallest before clustering, so food labels and texture never
        # stretch the box.
        pool = [g for g in pool if g[3] >= tallest * 0.7]
        if len(pool) < 2:
            return None
        groups: list[list[tuple[int, int, int, int, int]]] = [[pool[0]]]
        for g in pool[1:]:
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
        # A title band taller than ~1/3 of the poster is backdrop clutter
        # (faces, smoke, credit swarms), never display type. Refuse it so a
        # mega-cluster can't claim the guaranteed slot.
        if abot - atop > h_total * 0.33:
            return None
        return (0.0, atop, abot - atop, ax0, ax1, "anchor")

    anchors: list[tuple[float, int, int, int, int, str]] = []
    low_glyphs = [
        (x, y, w, h, a)
        for (x, y, w, h, a) in glyphs
        if y + h / 2 > h_total * 0.60 and h > h_total * 0.07
    ]
    bottom_anchor = _anchor(low_glyphs)
    if bottom_anchor is not None:
        anchors.append(bottom_anchor)
    top_glyphs = [
        (x, y, w, h, a)
        for (x, y, w, h, a) in glyphs
        if y + h / 2 < h_total * 0.35 and h > h_total * 0.05
    ]
    top_anchor = _anchor(top_glyphs)
    if top_anchor is not None:
        anchors.append(top_anchor)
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
    for anchor in anchors:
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


_REMBG_SESSION = None


def _get_rembg_session():
    """Lazily load and cache the ONNX runtime session for neural matting."""
    global _REMBG_SESSION
    if _REMBG_SESSION is None:
        try:
            import rembg

            _REMBG_SESSION = rembg.new_session("u2net")
        except Exception:
            _REMBG_SESSION = False
    return _REMBG_SESSION if _REMBG_SESSION is not False else None


def _extract_title_ai(
    crop: np.ndarray,
    feather: int = 1,
    threshold: int | None = None,
    declutter: int = 0,
) -> Image.Image:
    """Neural title matting using U2Net deep semantic segmentation.

    Extracts letterforms and typographic emblems while cleanly suppressing complex,
    textured, scenic, and gradient poster backgrounds. Post-processes the alpha mask
    with intelligent connected-component decluttering and optional edge softening.
    """
    session = _get_rembg_session()
    if session is None:
        raise RuntimeError("Neural matting session unavailable")

    h, w = crop.shape[:2]
    pil_crop = Image.fromarray(cv2.cvtColor(crop, cv2.COLOR_BGR2RGB))

    import rembg

    cutout = rembg.remove(pil_crop, session=session)
    arr = np.array(cutout)
    alpha = arr[:, :, 3].astype(np.float32)

    # 1. Background Cleanup / Alpha Threshold tuning
    if threshold is not None:
        t_val = min(
            250.0,
            max(5.0, float(threshold) if threshold <= 255 else float(threshold) * 255.0 / 400.0),
        )
        alpha = np.clip((alpha - t_val) / max(1.0, 255.0 - t_val), 0.0, 1.0) * 255.0
    else:
        alpha[alpha < 15.0] = 0.0

    # 2. Intelligent Typographic Declutter (0-3)
    if declutter > 0:
        bin_mask = (alpha > 35.0).astype(np.uint8)
        num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(bin_mask, 8)
        if num_labels > 1:
            heights = [stats[i, cv2.CC_STAT_HEIGHT] for i in range(1, num_labels)]
            areas = [stats[i, cv2.CC_STAT_AREA] for i in range(1, num_labels)]
            max_h = max(heights) if heights else 1
            max_a = max(areas) if areas else 1
            crop_area = w * h

            keep = np.zeros(num_labels, dtype=bool)
            for i in range(1, num_labels):
                a = stats[i, cv2.CC_STAT_AREA]
                cw = stats[i, cv2.CC_STAT_WIDTH]
                ch = stats[i, cv2.CC_STAT_HEIGHT]
                fill = a / max(1, cw * ch)
                aspect = max(cw, ch) / max(1, min(cw, ch))

                if declutter == 1:
                    # Light: Remove isolated noise speckles and thin wispy floaters
                    if a < max(35, int(0.0004 * crop_area)):
                        continue
                    if fill < 0.2 and aspect > 8 and a < 0.02 * max_a:
                        continue
                    keep[i] = True
                elif declutter == 2:
                    # Medium: Isolate title treatment; suppress small billing lines, taglines, actor names
                    if a < max(50, int(0.0008 * crop_area)):
                        continue
                    if ch < 0.22 * max_h and a < 0.03 * max_a:
                        continue
                    if fill < 0.25 and aspect > 6 and a < 0.03 * max_a:
                        continue
                    keep[i] = True
                elif declutter >= 3:
                    # Strict: Primary title lettering only
                    if a < max(80, int(0.0015 * crop_area)):
                        continue
                    if ch < 0.38 * max_h and a < 0.07 * max_a:
                        continue
                    keep[i] = True

            alpha_mask = keep[labels].astype(np.float32)
            alpha = alpha * alpha_mask

    # 3. Edge Softening / Feathering
    if feather > 0:
        k = feather * 2 + 1
        alpha = cv2.GaussianBlur(alpha, (k, k), 0)

    alpha_clamped = np.clip(alpha, 0, 255).astype(np.uint8)
    rgba = np.dstack([cv2.cvtColor(crop, cv2.COLOR_BGR2RGB), alpha_clamped])
    return Image.fromarray(rgba, mode="RGBA")


def _extract_title_color_match(
    crop: np.ndarray,
    match_color: str | None = None,
    tolerance: int | None = None,
    feather: int = 1,
    declutter: int = 0,
) -> Image.Image:
    """Color-match extraction: keys out a uniform or near-uniform backdrop color.

    Calculates perceptual distance in CIELAB color space from the target color
    (either explicitly specified hex, or auto-sampled from crop border/corners).
    Ideal for titles with solid, studio-tinted, or flat colored backgrounds.
    """
    h, w = crop.shape[:2]
    rgb_crop = cv2.cvtColor(crop, cv2.COLOR_BGR2RGB)

    bg_rgb = None
    if match_color and match_color.startswith("#") and len(match_color) in (4, 7):
        hex_clean = match_color.lstrip("#")
        if len(hex_clean) == 3:
            hex_clean = "".join(c * 2 for c in hex_clean)
        try:
            bg_rgb = np.array(
                [int(hex_clean[i : i + 2], 16) for i in (0, 2, 4)], dtype=np.uint8
            )
        except ValueError:
            bg_rgb = None

    if bg_rgb is None:
        # Auto-sample from perimeter border pixels (corners & edges)
        border = np.concatenate(
            [rgb_crop[0, :], rgb_crop[-1, :], rgb_crop[:, 0], rgb_crop[:, -1]]
        )
        bg_rgb = np.median(border, axis=0).astype(np.uint8)

    # Convert to CIELAB for perceptual color distance
    lab = cv2.cvtColor(rgb_crop, cv2.COLOR_RGB2LAB).astype(np.float32)
    bg_lab = cv2.cvtColor(np.uint8([[bg_rgb]]), cv2.COLOR_RGB2LAB)[0, 0].astype(
        np.float32
    )
    dist = np.linalg.norm(lab - bg_lab, axis=2)

    # Tolerance and smooth transition zone
    tol = float(tolerance if tolerance is not None else 18.0)
    soft = max(2.0, tol * 0.35)
    alpha = np.clip((dist - (tol - soft)) / (soft * 2.0), 0.0, 1.0)

    # Intelligent typographic declutter
    if declutter > 0:
        bin_mask = (alpha > 0.25).astype(np.uint8)
        num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(bin_mask, 8)
        if num_labels > 1:
            crop_area = w * h
            areas = [stats[i, cv2.CC_STAT_AREA] for i in range(1, num_labels)]
            heights = [stats[i, cv2.CC_STAT_HEIGHT] for i in range(1, num_labels)]
            max_a = max(areas) if areas else 1
            max_h = max(heights) if heights else 1

            keep = np.zeros(num_labels, dtype=bool)
            for i in range(1, num_labels):
                a = stats[i, cv2.CC_STAT_AREA]
                ch = stats[i, cv2.CC_STAT_HEIGHT]
                cw = stats[i, cv2.CC_STAT_WIDTH]
                fill = a / max(1, cw * ch)
                aspect = max(cw, ch) / max(1, min(cw, ch))

                if declutter == 1:
                    if a < max(25, int(0.0003 * crop_area)):
                        continue
                    if fill < 0.2 and aspect > 8 and a < 0.02 * max_a:
                        continue
                    keep[i] = True
                elif declutter == 2:
                    if a < max(40, int(0.0006 * crop_area)):
                        continue
                    if ch < 0.20 * max_h and a < 0.03 * max_a:
                        continue
                    keep[i] = True
                elif declutter >= 3:
                    if a < max(60, int(0.001 * crop_area)):
                        continue
                    if ch < 0.35 * max_h and a < 0.06 * max_a:
                        continue
                    keep[i] = True

            alpha = alpha * keep[labels].astype(np.float32)

    # Edge feathering
    if feather > 0:
        k = feather * 2 + 1
        alpha = cv2.GaussianBlur(alpha, (k, k), 0)

    rgba = np.dstack([rgb_crop, (np.clip(alpha, 0.0, 1.0) * 255.0).astype(np.uint8)])
    return Image.fromarray(rgba, mode="RGBA")


def extract_title(
    image_path: Path,
    bbox: tuple[float, float, float, float],
    mode: str = "ai",
    feather: int = 1,
    threshold: int | None = None,
    declutter: int = 0,
    match_color: str | None = None,
    tolerance: int | None = None,
) -> Image.Image:
    """Cut a title treatment out of a poster region.

    ``mode="ai"`` applies U2Net deep neural matting to isolate lettering
    from complex, photographic, textured, or gradient backdrops, with
    connected-component typography decluttering.
    ``mode="color_match"`` keys out a solid or near-uniform backdrop color
    using perceptual distance in CIELAB space.
    ``mode="keyed"`` builds alpha from distance to border colors.
    ``mode="flat"`` returns the plain crop.
    """
    if mode not in {"ai", "color_match", "keyed", "flat"}:
        raise ValueError("mode must be 'ai', 'color_match', 'keyed', or 'flat'")
    declutter = int(max(0, min(3, declutter)))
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

    if mode == "color_match":
        tol = tolerance if tolerance is not None else threshold
        return _extract_title_color_match(
            crop,
            match_color=match_color,
            tolerance=tol,
            feather=feather,
            declutter=declutter,
        )

    if mode == "ai":
        try:
            return _extract_title_ai(
                crop, feather=feather, threshold=threshold, declutter=declutter
            )
        except Exception:
            pass

    border = np.concatenate(
        [
            crop[0, :, :].reshape(-1, 3),
            crop[-1, :, :].reshape(-1, 3),
            crop[:, 0, :].reshape(-1, 3),
            crop[:, -1, :].reshape(-1, 3),
        ]
    ).astype(np.float32)
    # Robust background: the DOMINANT border tones, not the median and not
    # a single global tone. On gradient/smoky edges a single tone lands
    # mid-texture and Otsu then splits texture against texture (the speckle
    # mush and backdrop slabs that leak into overlays). Keying
    # distance-to-nearest of three tones isolates the actual backdrop;
    # lettering is whatever differs from ALL of them.
    tones = _border_tones(border, tones=3)
    pixels = crop.astype(np.float32)
    distance = np.linalg.norm(
        pixels[:, :, None, :] - tones[None, None, :, :], axis=3
    ).min(axis=2)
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
    # Flood veto: background CONNECTED to the crop border (the gray slabs
    # and smoky washes that bleed through global thresholding) is forced
    # transparent even where its tone overlaps lettering. Enclosed
    # letterforms are unreachable to the flood and keep their alpha; and
    # high-confidence letter cores (alpha >= 0.75) are immune even if a
    # soft edge leaks inward, so the veto can only ever remove mush.
    flood_mask = np.zeros((h + 2, w + 2), np.uint8)
    blurred = cv2.GaussianBlur(crop, (5, 5), 0)
    step = max(4, min(w, h) // 120)
    seeds = (
        [(i, 0) for i in range(0, w, step)]
        + [(i, h - 1) for i in range(0, w, step)]
        + [(0, j) for j in range(0, h, step)]
        + [(w - 1, j) for j in range(0, h, step)]
    )
    for sx, sy in seeds:
        try:
            cv2.floodFill(
                blurred,
                flood_mask,
                (sx, sy),
                (0, 0, 0),
                (4, 4, 4),
                (4, 4, 4),
                flags=4 | (0 << 8) | cv2.FLOODFILL_MASK_ONLY,
            )
        except cv2.error:
            continue
    veto = flood_mask[1 : h + 1, 1 : w + 1] > 0
    alpha[veto & (alpha < 0.75)] = 0.0
    # Despeckle + fill: textured backdrops shatter the alpha into thousands
    # of noise blobs while punching pinholes in real strokes. Close pinholes,
    # drop components too small to be letterform, then soften edges.
    hard = (alpha > 0.5).astype(np.uint8)
    kernel3 = np.ones((3, 3), np.uint8)
    hard = cv2.morphologyEx(hard, cv2.MORPH_CLOSE, kernel3)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(hard, 8)
    # Noise floor: level 2+ raises it 4x (fine grain that survives the
    # close on textured backdrops).
    min_area = max(30.0, (0.00004 if declutter < 2 else 0.00016) * w * h)
    keep = np.zeros(count, dtype=bool)
    keep[0] = False
    for i in range(1, count):
        area = stats[i, cv2.CC_STAT_AREA]
        if area < min_area:
            continue
        cw, ch = stats[i, cv2.CC_STAT_WIDTH], stats[i, cv2.CC_STAT_HEIGHT]
        fill = area / max(1, cw * ch)
        aspect = max(cw, ch) / max(1, min(cw, ch))
        # Thin sparse structures (ropes, masts, scratch texture) are never
        # letterforms, even when large: letters are solid (fill ~0.5+ even
        # weathered; an "I" still fills ~0.9). Level 0 exempts giants here
        # (the old "manual cleanup dial" punt); level 1+ judges every size,
        # so big wispy remnants finally die. Level 3 additionally drops
        # low-fill medium pieces, but never anything at/above 10% of the
        # crop — the title itself is always safe.
        giant = area >= 0.05 * w * h
        if fill < 0.5 and aspect > 5.0 and (not giant or declutter >= 1):
            continue
        if declutter >= 3 and fill < 0.35 and area < 0.10 * w * h:
            continue
        keep[i] = True
    hard = keep[labels].astype(np.uint8)
    alpha = hard.astype(np.float32)
    if feather > 0:
        k = feather * 2 + 1
        alpha = cv2.GaussianBlur(alpha, (k, k), 0)
    rgba = np.dstack(
        [cv2.cvtColor(crop, cv2.COLOR_BGR2RGB), (alpha * 255).astype(np.uint8)]
    )
    image = Image.fromarray(rgba, mode="RGBA")
    alpha_channel = np.array(image)[:, :, 3]
    ys, xs = np.where(alpha_channel > 24)
    if len(xs) > 0 and len(ys) > 0:
        x0, x1 = max(0, xs.min() - 2), min(image.width, xs.max() + 3)
        y0, y1 = max(0, ys.min() - 2), min(image.height, ys.max() + 3)
        if x1 > x0 and y1 > y0:
            image = image.crop((x0, y0, x1, y1))
    return image
