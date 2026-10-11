from types import SimpleNamespace

import io
import numpy as np
import pytest
from fastapi import HTTPException
from PIL import Image

from app.api import title_treatment as treatment_api
from app.config import settings


def _synthetic_poster(path, width=400, height=600) -> None:
    canvas = np.zeros((height, width, 3), dtype=np.uint8)
    canvas[:, :] = (24, 18, 12)
    y0 = int(height * 0.72)
    for i in range(5):
        x = 30 + i * 68
        canvas[y0 : y0 + 90, x : x + 44] = (232, 222, 200)
    Image.fromarray(canvas[:, :, ::-1]).save(path)


class FakeSession:
    def __init__(self, asset) -> None:
        self.asset = asset

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def get(self, _model, _id):
        return self.asset

    def add(self, _row) -> None:
        return None

    def commit(self) -> None:
        return None

    def rollback(self) -> None:
        return None


def _install(monkeypatch, tmp_path, asset) -> None:
    monkeypatch.setattr(settings, "library_root", tmp_path / "library")
    monkeypatch.setattr(
        treatment_api, "SessionLocal", lambda: FakeSession(asset)
    )


def _make_token(tmp_library, name="source.png"):
    from uuid import uuid4

    token = uuid4().hex
    directory = tmp_library / "tmp" / "title-treatment" / token
    directory.mkdir(parents=True, exist_ok=True)
    _synthetic_poster(directory / name)
    return token


def test_save_persists_source_and_current_returns_params(monkeypatch, tmp_path) -> None:
    asset = SimpleNamespace(id="asset-1")
    _install(monkeypatch, tmp_path, asset)
    token = _make_token(tmp_path / "library")

    response = treatment_api.save(
        "asset-1",
        treatment_api.TitleParams(
            token=token, x=0.0, y=0.7, w=1.0, h=0.25, mode="flat", feather=1
        ),
    )
    asset_dir = tmp_path / "library" / "assets" / "asset-1"
    # Save returns a cache-busted URL (mtime query) so re-cuts beat caches.
    assert response.url.startswith("/media/asset-1/title-treatment.png?v=")
    assert (asset_dir / "title-treatment.png").is_file()
    assert (asset_dir / "title-treatment-source.png").is_file()
    assert (asset_dir / "title-treatment.json").is_file()

    current = treatment_api.current("asset-1")
    assert current.url is not None
    assert current.url.startswith("/media/asset-1/title-treatment.png?v=")
    assert current.params is not None
    assert current.params["mode"] == "flat"
    assert current.params["w"] == 1.0


def test_edit_token_restores_workspace_from_stored_source(monkeypatch, tmp_path) -> None:
    asset = SimpleNamespace(id="asset-1")
    _install(monkeypatch, tmp_path, asset)
    token = _make_token(tmp_path / "library")
    treatment_api.save(
        "asset-1",
        treatment_api.TitleParams(
            token=token, x=0.0, y=0.7, w=1.0, h=0.25, mode="flat", feather=1
        ),
    )

    edit = treatment_api.edit_token("asset-1")
    workspace = tmp_path / "library" / "tmp" / "title-treatment" / edit.token
    assert (workspace / "source.png").is_file()
    assert edit.width > 0 and edit.height > 0
    assert len(edit.bands) >= 1


def test_edit_token_404_for_legacy_overlay_without_source(monkeypatch, tmp_path) -> None:
    asset = SimpleNamespace(id="legacy-1")
    _install(monkeypatch, tmp_path, asset)
    asset_dir = tmp_path / "library" / "assets" / "legacy-1"
    asset_dir.mkdir(parents=True, exist_ok=True)
    Image.new("RGBA", (100, 40), (255, 255, 255, 255)).save(asset_dir / "title-treatment.png")

    with pytest.raises(HTTPException) as exc:
        treatment_api.edit_token("legacy-1")
    assert exc.value.status_code == 404


class _FakeUpload:
    def __init__(self, filename: str, payload: bytes) -> None:
        self.filename = filename
        self.file = io.BytesIO(payload)


def test_replace_source_swaps_poster_without_touching_overlay(monkeypatch, tmp_path) -> None:
    asset = SimpleNamespace(id="asset-1")
    _install(monkeypatch, tmp_path, asset)
    token = _make_token(tmp_path / "library")
    treatment_api.save(
        "asset-1",
        treatment_api.TitleParams(
            token=token, x=0.0, y=0.7, w=1.0, h=0.25, mode="flat", feather=1
        ),
    )
    asset_dir = tmp_path / "library" / "assets" / "asset-1"
    overlay_before = (asset_dir / "title-treatment.png").read_bytes()
    meta_before = (asset_dir / "title-treatment.json").read_text(encoding="utf-8")

    buf = io.BytesIO()
    Image.new("RGB", (200, 300), (10, 20, 30)).save(buf, format="JPEG")
    response = treatment_api.replace_source(
        "asset-1", _FakeUpload("wanted.jpg", buf.getvalue())
    )

    assert response.url.startswith("/media/asset-1/title-treatment-source.jpg")
    assert (response.width, response.height) == (200, 300)
    assert not (asset_dir / "title-treatment-source.png").exists()
    assert (asset_dir / "title-treatment-source.jpg").is_file()
    # Overlay + meta untouched.
    assert (asset_dir / "title-treatment.png").read_bytes() == overlay_before
    assert (asset_dir / "title-treatment.json").read_text(encoding="utf-8") == meta_before
    # The swapped source feeds future re-edits.
    edit = treatment_api.edit_token("asset-1")
    assert (edit.width, edit.height) == (200, 300)


def test_replace_source_set_as_poster_updates_poster_url(monkeypatch, tmp_path) -> None:
    asset = SimpleNamespace(id="asset-1", poster_url=None)
    _install(monkeypatch, tmp_path, asset)
    token = _make_token(tmp_path / "library")
    treatment_api.save(
        "asset-1",
        treatment_api.TitleParams(
            token=token, x=0.0, y=0.7, w=1.0, h=0.25, mode="flat", feather=1
        ),
    )
    asset_dir = tmp_path / "library" / "assets" / "asset-1"

    buf = io.BytesIO()
    Image.new("RGB", (200, 300), (10, 20, 30)).save(buf, format="JPEG")

    # Default: set_as_poster defaults to False, so poster across the app is untouched.
    treatment_api.replace_source("asset-1", _FakeUpload("wanted.jpg", buf.getvalue()))
    assert asset.poster_url is None
    assert not list(asset_dir.glob("poster_custom.*"))

    # Opt-in: set_as_poster=True updates poster_custom and asset.poster_url across the app.
    response = treatment_api.replace_source(
        "asset-1", _FakeUpload("wanted.jpg", buf.getvalue()), set_as_poster=True
    )
    assert (asset_dir / "poster_custom.jpg").is_file()
    assert asset.poster_url is not None
    assert asset.poster_url.startswith("/media/asset-1/poster_custom.jpg")
    assert response.url.startswith("/media/asset-1/title-treatment-source.jpg")


def test_replace_source_rejects_non_image(monkeypatch, tmp_path) -> None:
    asset = SimpleNamespace(id="asset-1")
    _install(monkeypatch, tmp_path, asset)
    asset_dir = tmp_path / "library" / "assets" / "asset-1"
    asset_dir.mkdir(parents=True, exist_ok=True)
    Image.new("RGBA", (100, 40), (255, 255, 255, 255)).save(asset_dir / "title-treatment.png")

    with pytest.raises(HTTPException) as exc:
        treatment_api.replace_source("asset-1", _FakeUpload("nope.txt", b"not an image"))
    assert exc.value.status_code == 422


def test_remove_cleans_overlay_meta_and_source(monkeypatch, tmp_path) -> None:
    asset = SimpleNamespace(id="asset-1")
    _install(monkeypatch, tmp_path, asset)
    token = _make_token(tmp_path / "library")
    treatment_api.save(
        "asset-1",
        treatment_api.TitleParams(
            token=token, x=0.0, y=0.7, w=1.0, h=0.25, mode="flat", feather=1
        ),
    )
    treatment_api.remove("asset-1")
    asset_dir = tmp_path / "library" / "assets" / "asset-1"
    assert not (asset_dir / "title-treatment.png").exists()
    assert not (asset_dir / "title-treatment.json").exists()
    assert not (asset_dir / "title-treatment-source.png").exists()


def test_save_persists_display_scale(monkeypatch, tmp_path) -> None:
    import json

    asset = SimpleNamespace(id="asset-1")
    _install(monkeypatch, tmp_path, asset)
    token = _make_token(tmp_path / "library")
    treatment_api.save(
        "asset-1",
        treatment_api.TitleParams(
            token=token,
            x=0.0,
            y=0.7,
            w=1.0,
            h=0.25,
            mode="flat",
            feather=1,
            display_scale=0.7,
        ),
    )
    meta = json.loads(
        (tmp_path / "library" / "assets" / "asset-1" / "title-treatment.json").read_text()
    )
    assert meta["display"] == {"scale": 0.7}
    assert treatment_api.current("asset-1").params["display"] == {"scale": 0.7}


def test_update_display_merges_scale_without_recutting(monkeypatch, tmp_path) -> None:
    asset = SimpleNamespace(id="asset-1")
    _install(monkeypatch, tmp_path, asset)
    token = _make_token(tmp_path / "library")
    treatment_api.save(
        "asset-1",
        treatment_api.TitleParams(
            token=token, x=0.0, y=0.7, w=1.0, h=0.25, mode="flat", feather=1
        ),
    )
    updated = treatment_api.update_display(
        "asset-1", treatment_api.DisplayUpdate(scale=0.6)
    )
    assert updated.url.startswith("/media/asset-1/title-treatment.png?v=")
    assert updated.params["display"] == {"scale": 0.6}
    assert updated.params["mode"] == "flat"
    assert (tmp_path / "library" / "assets" / "asset-1" / "title-treatment.png").is_file()


def test_update_display_404_without_overlay(monkeypatch, tmp_path) -> None:
    asset = SimpleNamespace(id="missing-1")
    _install(monkeypatch, tmp_path, asset)
    with pytest.raises(HTTPException) as exc:
        treatment_api.update_display(
            "missing-1", treatment_api.DisplayUpdate(scale=0.8)
        )
    assert exc.value.status_code == 404


def test_library_treatment_display_mapping(tmp_path) -> None:
    import json

    from app.api.library import _treatment_display

    asset_dir = tmp_path / "assets" / "a1"
    asset_dir.mkdir(parents=True)
    assert _treatment_display(asset_dir) is None
    (asset_dir / "title-treatment.json").write_text(
        json.dumps({"display": {"scale": 0.7}})
    )
    mapped = _treatment_display(asset_dir)
    assert mapped is not None and mapped.scale == 0.7
    (asset_dir / "title-treatment.json").write_text(
        json.dumps({"display": {"scale": 1.0}})
    )
    assert _treatment_display(asset_dir) is None
    (asset_dir / "title-treatment.json").write_text("not json{{{")
    assert _treatment_display(asset_dir) is None


def test_save_records_declutter_level(monkeypatch, tmp_path) -> None:
    import json

    asset = SimpleNamespace(id="asset-1")
    _install(monkeypatch, tmp_path, asset)
    token = _make_token(tmp_path / "library")
    treatment_api.save(
        "asset-1",
        treatment_api.TitleParams(
            token=token, x=0.0, y=0.7, w=1.0, h=0.25, mode="keyed",
            feather=1, declutter=2,
        ),
    )
    meta = json.loads(
        (tmp_path / "library" / "assets" / "asset-1" / "title-treatment.json").read_text()
    )
    assert meta["declutter"] == 2
    assert treatment_api.current("asset-1").params["declutter"] == 2


def _upload_file(png_bytes: bytes, filename: str | None = None):
    import io

    return SimpleNamespace(file=io.BytesIO(png_bytes), filename=filename)


def test_save_png_roundtrip(monkeypatch, tmp_path) -> None:
    import io
    import json

    asset = SimpleNamespace(id="asset-1")
    _install(monkeypatch, tmp_path, asset)
    overlay = Image.new("RGBA", (300, 90), (235, 225, 200, 255))
    buffer = io.BytesIO()
    overlay.save(buffer, format="PNG")

    response = treatment_api.save_png(
        "asset-1",
        _upload_file(buffer.getvalue()),
        display_scale=0.8,
        display_x=None,
        display_y=None,
        display_w=None,
    )
    asset_dir = tmp_path / "library" / "assets" / "asset-1"
    assert response.url.startswith("/media/asset-1/title-treatment.png?v=")
    assert response.width == 300
    saved = Image.open(asset_dir / "title-treatment.png")
    assert saved.mode == "RGBA" and saved.size == (300, 90)
    meta = json.loads((asset_dir / "title-treatment.json").read_text())
    assert meta["mode"] == "manual"
    assert meta["display"] == {"scale": 0.8}


def test_save_png_rejects_non_image(monkeypatch, tmp_path) -> None:
    asset = SimpleNamespace(id="asset-1")
    _install(monkeypatch, tmp_path, asset)
    with pytest.raises(HTTPException) as exc:
        treatment_api.save_png("asset-1", _upload_file(b"definitely not png"))
    assert exc.value.status_code == 422
    with pytest.raises(HTTPException) as exc2:
        treatment_api.save_png("asset-1", _upload_file(b""))
    assert exc2.value.status_code == 422


def test_save_webp_roundtrip(monkeypatch, tmp_path) -> None:
    import io
    import json

    asset = SimpleNamespace(id="asset-1")
    _install(monkeypatch, tmp_path, asset)
    overlay = Image.new("RGBA", (320, 100), (200, 100, 50, 255))
    buffer = io.BytesIO()
    overlay.save(buffer, format="WEBP")

    response = treatment_api.save_png(
        "asset-1",
        _upload_file(buffer.getvalue()),
        display_scale=0.9,
    )
    asset_dir = tmp_path / "library" / "assets" / "asset-1"
    assert response.url.startswith("/media/asset-1/title-treatment.png?v=")
    assert response.width == 320
    saved = Image.open(asset_dir / "title-treatment.png")
    assert saved.mode == "RGBA" and saved.size == (320, 100)
    meta = json.loads((asset_dir / "title-treatment.json").read_text())
    assert meta["mode"] == "manual"
    assert meta["display"] == {"scale": 0.9}


def test_edit_token_returns_source_url_and_params(monkeypatch, tmp_path) -> None:
    import json

    asset = SimpleNamespace(id="asset-1", state="DRAFT")
    _install(monkeypatch, tmp_path, asset)
    asset_dir = tmp_path / "library" / "assets" / "asset-1"
    asset_dir.mkdir(parents=True)
    _synthetic_poster(asset_dir / "title-treatment-source.webp")
    meta = {
        "x": 0.12,
        "y": 0.65,
        "w": 0.76,
        "h": 0.22,
        "mode": "keyed",
        "feather": 2,
        "threshold": 120,
    }
    (asset_dir / "title-treatment.json").write_text(json.dumps(meta))

    resp = treatment_api.edit_token("asset-1")
    assert resp.source_url is not None
    assert resp.source_url.startswith("/media/asset-1/title-treatment-source.webp?v=")
    assert resp.params is not None
    assert resp.params["x"] == 0.12
    assert resp.params["feather"] == 2


def test_save_png_preserves_prior_extraction_dials(monkeypatch, tmp_path) -> None:
    import io
    import json

    asset = SimpleNamespace(id="asset-1", state="DRAFT")
    _install(monkeypatch, tmp_path, asset)
    asset_dir = tmp_path / "library" / "assets" / "asset-1"
    asset_dir.mkdir(parents=True)
    initial_meta = {
        "x": 0.15,
        "y": 0.70,
        "w": 0.80,
        "h": 0.25,
        "feather": 3,
        "threshold": 80,
    }
    (asset_dir / "title-treatment.json").write_text(json.dumps(initial_meta))

    overlay = Image.new("RGBA", (200, 60), (255, 255, 255, 255))
    buf = io.BytesIO()
    overlay.save(buf, format="PNG")

    # Call save_png without passing dials - it should preserve existing ones
    treatment_api.save_png(
        "asset-1",
        _upload_file(buf.getvalue()),
        display_scale=0.85,
    )

    saved_meta = json.loads((asset_dir / "title-treatment.json").read_text())
    assert saved_meta["mode"] == "manual"
    assert saved_meta["display"]["scale"] == 0.85
    assert saved_meta["x"] == 0.15
    assert saved_meta["y"] == 0.70
    assert saved_meta["w"] == 0.80
    assert saved_meta["h"] == 0.25
    assert saved_meta["feather"] == 3
    assert saved_meta["threshold"] == 80


def test_save_png_direct_mode_does_not_inherit_extraction_dials(monkeypatch, tmp_path) -> None:
    import io
    import json

    asset = SimpleNamespace(id="asset-1", state="DRAFT")
    _install(monkeypatch, tmp_path, asset)
    asset_dir = tmp_path / "library" / "assets" / "asset-1"
    asset_dir.mkdir(parents=True)
    initial_meta = {
        "x": 0.15,
        "y": 0.70,
        "w": 0.80,
        "h": 0.25,
        "feather": 3,
        "threshold": 80,
    }
    (asset_dir / "title-treatment.json").write_text(json.dumps(initial_meta))

    overlay = Image.new("RGBA", (200, 60), (255, 255, 255, 255))
    buf = io.BytesIO()
    overlay.save(buf, format="PNG")

    treatment_api.save_png(
        "asset-1",
        _upload_file(buf.getvalue()),
        display_scale=0.9,
        mode="direct",
    )

    saved_meta = json.loads((asset_dir / "title-treatment.json").read_text())
    assert saved_meta["mode"] == "direct"
    assert saved_meta["display"]["scale"] == 0.9
    assert "x" not in saved_meta
    assert "feather" not in saved_meta


def test_detect_accepts_jpeg_and_save_png_cleans_token(monkeypatch, tmp_path) -> None:
    import io

    asset = SimpleNamespace(id="asset-1", state="DRAFT")
    _install(monkeypatch, tmp_path, asset)
    asset_dir = tmp_path / "library" / "assets" / "asset-1"
    asset_dir.mkdir(parents=True)

    img = Image.new("RGB", (300, 100), (255, 255, 255))
    buf = io.BytesIO()
    img.save(buf, format="JPEG")

    resp = treatment_api.detect("asset-1", _upload_file(buf.getvalue(), filename="title.jpg"))
    assert resp.token is not None
    assert resp.width == 300
    assert resp.height == 100

    token_dir = tmp_path / "library" / "tmp" / "title-treatment" / resp.token
    assert token_dir.is_dir()

    # save_png passing token cleans up token directory
    overlay = Image.new("RGBA", (300, 100), (0, 0, 0, 0))
    obuf = io.BytesIO()
    overlay.save(obuf, format="PNG")

    treatment_api.save_png(
        "asset-1",
        _upload_file(obuf.getvalue()),
        mode="direct",
        token=resp.token,
    )
    assert not token_dir.exists()


def test_display_rotation_persists_and_parses(monkeypatch, tmp_path) -> None:
    from app.api.library import _treatment_display

    asset = SimpleNamespace(id="asset-rot", state="DRAFT")
    _install(monkeypatch, tmp_path, asset)
    asset_dir = tmp_path / "library" / "assets" / "asset-rot"
    asset_dir.mkdir(parents=True)

    token = _make_token(tmp_path / "library")
    treatment_api.save(
        "asset-rot",
        treatment_api.TitleParams(
            token=token,
            x=0.1,
            y=0.7,
            w=0.8,
            h=0.2,
            display_scale=0.9,
            display_x=12.0,
            display_y=8.0,
            display_w=75.0,
            display_rot=-15.0,
        ),
    )

    cur = treatment_api.current("asset-rot")
    assert cur.params["display"]["rot"] == -15.0

    disp = _treatment_display(asset_dir)
    assert disp is not None
    assert disp.rot == -15.0

    # update_display PATCH
    treatment_api.update_display(
        "asset-rot",
        treatment_api.DisplayUpdate(scale=0.95, x=10.0, y=5.0, w=80.0, rot=22.5),
    )
    cur2 = treatment_api.current("asset-rot")
    assert cur2.params["display"]["rot"] == 22.5
    disp2 = _treatment_display(asset_dir)
    assert disp2 is not None
    assert disp2.rot == 22.5


def test_ai_mode_preview_and_save(monkeypatch, tmp_path) -> None:
    asset = SimpleNamespace(id="asset-ai", state="DRAFT")
    _install(monkeypatch, tmp_path, asset)
    token = _make_token(tmp_path / "library")

    # Preview with AI mode
    resp = treatment_api.preview(
        "asset-ai",
        treatment_api.TitleParams(
            token=token,
            x=0.05,
            y=0.6,
            w=0.9,
            h=0.3,
            mode="ai",
            declutter=1,
            feather=1,
        ),
    )
    assert resp.media_type == "image/png"
    assert len(resp.body) > 100

    # Save with AI mode
    saved = treatment_api.save(
        "asset-ai",
        treatment_api.TitleParams(
            token=token,
            x=0.05,
            y=0.6,
            w=0.9,
            h=0.3,
            mode="ai",
            declutter=2,
            feather=2,
        ),
    )
    assert saved.url.startswith("/media/asset-ai/title-treatment.png?v=")
    cur = treatment_api.current("asset-ai")
    assert cur.params["mode"] == "ai"
    assert cur.params["declutter"] == 2
    assert cur.params["feather"] == 2

def test_color_match_preview_and_save(monkeypatch, tmp_path) -> None:
    asset = SimpleNamespace(id="asset-cm", state="DRAFT")
    _install(monkeypatch, tmp_path, asset)
    token = _make_token(tmp_path / "library")

    # Preview with auto color match
    resp = treatment_api.preview(
        "asset-cm",
        treatment_api.TitleParams(
            token=token,
            x=0.05,
            y=0.6,
            w=0.9,
            h=0.3,
            mode="color_match",
            declutter=1,
            feather=1,
            tolerance=18,
        ),
    )
    assert resp.media_type == "image/png"
    assert len(resp.body) > 100

    # Save with custom match_color and tolerance
    saved = treatment_api.save(
        "asset-cm",
        treatment_api.TitleParams(
            token=token,
            x=0.05,
            y=0.6,
            w=0.9,
            h=0.3,
            mode="color_match",
            declutter=1,
            feather=1,
            match_color="#18120c",
            tolerance=22,
        ),
    )
    assert saved.url.startswith("/media/asset-cm/title-treatment.png?v=")
    cur = treatment_api.current("asset-cm")
    assert cur.params["mode"] == "color_match"
    assert cur.params["match_color"] == "#18120c"
    assert cur.params["tolerance"] == 22

    # Also test save_png preserves match_color and tolerance
    png_buf = io.BytesIO()
    Image.new("RGBA", (100, 50), (200, 100, 50, 255)).save(png_buf, format="PNG")
    upload = _FakeUpload("overlay.png", png_buf.getvalue())
    saved_png = treatment_api.save_png(
        "asset-cm",
        image=upload,
        mode="color_match",
        tolerance=26,
        match_color="#223344",
    )
    assert saved_png.width == 100
    cur_png = treatment_api.current("asset-cm")
    assert cur_png.params["mode"] == "color_match"
    assert cur_png.params["match_color"] == "#223344"
    assert cur_png.params["tolerance"] == 26

