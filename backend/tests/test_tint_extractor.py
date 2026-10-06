from pathlib import Path
from PIL import Image

from app.analysis.tint_extractor import extract_tint_from_image_path
from app.storage.convex_sync import build_sync_payload, delete_movie_from_convex


def test_build_sync_payload_with_tint_and_treatments():
    payload = build_sync_payload(
        asset_id="test-asset-123",
        title="Interstellar",
        tint_color="rgb(220, 40, 30)",
        title_treatment_url="/media/test-asset-123/title-treatment.png",
        title_treatment_source_url="/media/test-asset-123/title-treatment-source.webp",
    )
    assert payload["assetId"] == "test-asset-123"
    assert payload["title"] == "Interstellar"
    assert payload["tintColor"] == "rgb(220, 40, 30)"
    assert payload["titleTreatmentUrl"] == "/media/test-asset-123/title-treatment.png"
    assert payload["titleTreatmentSourceUrl"] == "/media/test-asset-123/title-treatment-source.webp"


def test_extract_tint_from_synthetic_image(tmp_path: Path):
    # Create a solid vibrant red test image
    img_path = tmp_path / "test_poster.webp"
    img = Image.new("RGB", (100, 150), color=(230, 25, 20))
    img.save(img_path)

    tint = extract_tint_from_image_path(img_path)
    assert tint is not None
    assert tint.startswith("rgb(")
    assert tint.endswith(")")


def test_extract_tint_nonexistent_file():
    assert extract_tint_from_image_path("nonexistent-path.webp") is None
    assert extract_tint_from_image_path(None) is None


def test_delete_movie_from_convex_does_not_raise():
    # Should run in background daemon thread and not raise
    delete_movie_from_convex("test-asset-delete-id")


def test_build_sync_payload_with_dual_tints():
    from app.storage.convex_sync import update_movie_tints_in_convex

    payload = build_sync_payload(
        asset_id="dual-tint-asset",
        title="Dune",
        poster_tint="rgb(180, 90, 40)",
        backdrop_tint="rgb(40, 110, 160)",
        title_treatment_url="/media/dual-tint-asset/title-treatment.png",
    )
    assert payload["assetId"] == "dual-tint-asset"
    assert payload["posterTint"] == "rgb(180, 90, 40)"
    assert payload["backdropTint"] == "rgb(40, 110, 160)"
    # Backwards-compatible alias for existing consumers
    assert payload["tintColor"] == "rgb(180, 90, 40)"

    # Calling update_movie_tints_in_convex should run without error in daemon thread
    update_movie_tints_in_convex(
        "dual-tint-asset",
        poster_tint="rgb(180, 90, 40)",
        backdrop_tint="rgb(40, 110, 160)",
    )


def test_extract_distinct_tints_for_poster_and_backdrop(tmp_path: Path):
    poster_path = tmp_path / "poster.webp"
    # Warm amber portrait
    img_poster = Image.new("RGB", (100, 150), color=(210, 110, 30))
    img_poster.save(poster_path)

    backdrop_path = tmp_path / "backdrop.webp"
    # Deep cyan landscape
    img_backdrop = Image.new("RGB", (192, 108), color=(30, 140, 180))
    img_backdrop.save(backdrop_path)

    poster_tint = extract_tint_from_image_path(poster_path)
    backdrop_tint = extract_tint_from_image_path(backdrop_path)

    assert poster_tint is not None
    assert backdrop_tint is not None
    assert poster_tint != backdrop_tint
    assert "rgb" in poster_tint
    assert "rgb" in backdrop_tint
