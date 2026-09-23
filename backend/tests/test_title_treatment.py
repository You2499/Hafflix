import numpy as np
from PIL import Image

from app.analysis.title_treatment import detect_title_bands, extract_title


def _synthetic_poster(path, width=400, height=600) -> None:
    canvas = np.zeros((height, width, 3), dtype=np.uint8)
    canvas[:, :] = (24, 18, 12)
    # Title-like glyph bars across the bottom third.
    rng = np.random.default_rng(7)
    y0 = int(height * 0.72)
    for i in range(5):
        x = 30 + i * 68
        h = 90 + int(rng.integers(-6, 6))
        canvas[y0 : y0 + h, x : x + 44] = (232, 222, 200)
    # Small scattered bright specks elsewhere (clutter).
    for _ in range(40):
        x, y = rng.integers(0, width), rng.integers(0, int(height * 0.5))
        canvas[y : y + 6, x : x + 6] = (210, 200, 180)
    Image.fromarray(canvas[:, :, ::-1]).save(path)


def test_detect_title_bands_finds_bottom_band(tmp_path) -> None:
    src = tmp_path / "poster.png"
    _synthetic_poster(src)
    bands = detect_title_bands(src)
    assert len(bands) >= 1
    bottom = [b for b in bands if b.y > 0.5]
    assert bottom, "expected a bottom-zone title candidate"
    assert bottom[0].w > 0.5
    for band in bands:
        assert 0.0 <= band.x <= 1.0
        assert 0.0 <= band.y <= 1.0
        assert 0.0 < band.w <= 1.0
        assert 0.0 < band.h <= 1.0


def test_extract_title_keyed_produces_alpha(tmp_path) -> None:
    src = tmp_path / "poster.png"
    _synthetic_poster(src)
    bands = detect_title_bands(src)
    bottom = [b for b in bands if b.y > 0.5][0]
    keyed = extract_title(src, (bottom.x, bottom.y, bottom.w, bottom.h), mode="keyed")
    assert keyed.mode == "RGBA"
    alpha = np.array(keyed)[:, :, 3]
    assert float((alpha > 128).mean()) > 0.05
    assert float((alpha < 128).mean()) > 0.05


def test_extract_title_flat_and_validation(tmp_path) -> None:
    src = tmp_path / "poster.png"
    _synthetic_poster(src)
    flat = extract_title(src, (0.0, 0.7, 1.0, 0.25), mode="flat")
    assert flat.mode == "RGB"
    assert flat.size[0] > 0 and flat.size[1] > 0

    try:
        extract_title(src, (0.0, 0.0, 0.0, 0.0), mode="keyed")
    except ValueError:
        pass
    else:
        raise AssertionError("expected empty region to fail")

    try:
        extract_title(src, (0.0, 0.7, 1.0, 0.25), mode="bogus")
    except ValueError:
        pass
    else:
        raise AssertionError("expected bad mode to fail")


def _dark_top_poster(path, width=400, height=600) -> None:
    """Dark lettering on a light smoky top band, bright credits bottom.

    Mirrors posters where the title is dark-on-light: the legacy
    bright-only detector is blind here, and the credits block must not
    outscore the title.
    """
    canvas = np.zeros((height, width, 3), dtype=np.uint8)
    canvas[:, :] = (200, 190, 175)
    rng = np.random.default_rng(11)
    # Dark title bars across the top (6 glyphs).
    y0 = int(height * 0.06)
    for i in range(6):
        x = 20 + i * 60
        h = 70 + int(rng.integers(-4, 4))
        canvas[y0 : y0 + h, x : x + 40] = (35, 30, 25)
    # Bright dense credits swarm at the bottom (must not win).
    y1 = int(height * 0.85)
    for i in range(24):
        x = 10 + (i % 12) * 32
        y = y1 + (i // 12) * 22
        canvas[y : y + 14, x : x + 22] = (235, 225, 205)
    Image.fromarray(canvas[:, :, ::-1]).save(path)


def test_detect_title_bands_finds_dark_top_title_over_credits(tmp_path) -> None:
    src = tmp_path / "dark_poster.png"
    _dark_top_poster(src)
    bands = detect_title_bands(src)
    assert len(bands) >= 1
    top = [b for b in bands if b.y < 0.30]
    assert top, "expected a top-zone title candidate for dark-on-light art"
    assert top[0].w > 0.4


def test_extract_title_keyed_despeckles_textured_background(tmp_path) -> None:
    src = tmp_path / "dark_poster.png"
    _dark_top_poster(src)
    keyed = extract_title(src, (0.0, 0.03, 1.0, 0.20), mode="keyed")
    assert keyed.mode == "RGBA"
    alpha = np.array(keyed)[:, :, 3]
    assert float((alpha > 128).mean()) > 0.05
    assert float((alpha < 128).mean()) > 0.05
    import cv2

    count, _, stats, _ = cv2.connectedComponentsWithStats(
        (alpha > 128).astype("uint8"), 8
    )
    areas = sorted((int(s[4]) for s in stats[1:]), reverse=True)
    speckle = sum(1 for a in areas if a < 0.0002 * alpha.size)
    assert speckle < 60, f"extraction left {speckle} speckle blobs"


def test_extract_title_keyed_shrink_wraps_transparent_margins(tmp_path) -> None:
    # A box with generous margins around centered bright bars must come
    # back trimmed: edge rows/columns hold no ink, so left:0% on cards
    # truly reaches the visible letters.
    canvas = np.zeros((200, 400, 3), dtype=np.uint8)
    canvas[:, :] = (20, 16, 12)
    canvas[60:140, 100:300] = (235, 225, 200)
    src = tmp_path / "padded.png"
    Image.fromarray(canvas[:, :, ::-1]).save(src)
    keyed = extract_title(src, (0.0, 0.0, 1.0, 1.0), mode="keyed")
    assert keyed.mode == "RGBA"
    # 200x80 bars + breathing room + feather halo.
    assert keyed.size[0] <= 210
    assert keyed.size[1] <= 90
    alpha = np.array(keyed)[:, :, 3]
    assert int((alpha[0] > 8).sum()) == 0
    assert int((alpha[-1] > 8).sum()) == 0
    assert int((alpha[:, 0] > 8).sum()) == 0
    assert int((alpha[:, -1] > 8).sum()) == 0


def _gradient_poster(path, width=400, height=300) -> None:
    # Horizontal black-to-gray gradient backdrop with bright glyph bars:
    # a single global backdrop tone cannot key this cleanly.
    canvas = np.zeros((height, width, 3), dtype=np.uint8)
    ramp = np.linspace(8, 150, width).astype(np.uint8)
    canvas[:, :, 0] = ramp[None, :]
    canvas[:, :, 1] = (ramp * 0.9).astype(np.uint8)[None, :]
    canvas[:, :, 2] = (ramp * 0.75).astype(np.uint8)[None, :]
    y0 = int(height * 0.35)
    for i in range(4):
        x = 40 + i * 80
        canvas[y0 : y0 + 80, x : x + 52] = (235, 225, 200)
    Image.fromarray(canvas[:, :, ::-1]).save(path)


def test_extract_title_keyed_multi_tone_gradient_backdrop(tmp_path) -> None:
    src = tmp_path / "gradient.png"
    _gradient_poster(src)
    # Even a full-poster box collapses to the bars: the gradient backdrop
    # keys out at every tone instead of surviving as wash.
    keyed = extract_title(src, (0.0, 0.0, 1.0, 1.0), mode="keyed")
    assert keyed.size[1] <= 120
    alpha = np.array(keyed)[:, :, 3]
    assert float((alpha[10, :] > 128).mean()) > 0.2


def _blobby_poster(path, width=400, height=300) -> None:
    # Dark backdrop, bright glyph bars, plus one big sparse bright remnant
    # (wires/texture slab, 260x50 at 45% fill): large enough that level 0
    # exempts it as a giant, wispy enough to fail letterform shape.
    rng = np.random.default_rng(11)
    canvas = np.zeros((height, width, 3), dtype=np.uint8)
    canvas[:, :] = (22, 17, 12)
    y0 = int(height * 0.30)
    for i in range(4):
        x = 30 + i * 60
        canvas[y0 : y0 + 90, x : x + 40] = (235, 225, 200)
    slab = np.zeros((50, 260), dtype=np.uint8)
    slab[rng.random((50, 260)) < 0.45] = 255
    slab = slab > 0
    region = canvas[15:65, 90:350].reshape(-1, 3)
    region[slab.reshape(-1)] = (225, 215, 190)
    Image.fromarray(canvas[:, :, ::-1]).save(path)


def test_extract_title_declutter_judges_giants(tmp_path) -> None:
    src = tmp_path / "blobby.png"
    _blobby_poster(src)
    calm = np.array(extract_title(src, (0.0, 0.0, 1.0, 1.0), mode="keyed", declutter=0))[:, :, 3]
    strict = np.array(extract_title(src, (0.0, 0.0, 1.0, 1.0), mode="keyed", declutter=1))[:, :, 3]
    # The sparse slab (top band, y<90) survives level 0...
    assert float((calm[:90, :] > 128).mean()) > 0.02
    # ...but dies at level 1: the output shrink-wraps to the bars alone,
    # while the bars themselves stay dense.
    assert strict.shape[1] < 300
    assert float((strict > 128).mean()) > 0.15
