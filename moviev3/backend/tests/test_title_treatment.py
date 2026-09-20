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
