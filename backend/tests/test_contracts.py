from fastapi.testclient import TestClient

from app.domain.models import LibraryAsset, ProcessingStage, QualityBadges
from app.domain.stages import OFFLINE_STAGE_ORDER, RUNTIME_PROCESSING_IS_FORBIDDEN
from app.main import app


def test_health_contract() -> None:
    response = TestClient(app).get("/healthz")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "cinema-v3"}


def test_v3_endpoints_exist() -> None:
    paths = set(app.openapi()["paths"])
    required = {
        "/healthz",
        "/api/v3/library",
        "/api/v3/processing",
        "/api/v3/playback/{asset_id}",
        "/api/v3/ingest",
    }
    assert required <= paths


def test_api_models_emit_camel_case_contracts() -> None:
    asset = LibraryAsset(
        id="asset-1",
        title="Wedding",
        master_manifest_url="/media/master.m3u8",
        quality=QualityBadges(dolby_vision=True, audio_channels=6),
    )
    payload = asset.model_dump(by_alias=True)
    assert payload["masterManifestUrl"] == "/media/master.m3u8"
    assert payload["quality"]["dolbyVision"] is True
    assert payload["quality"]["audioChannels"] == 6


def test_pipeline_is_offline_only() -> None:
    assert RUNTIME_PROCESSING_IS_FORBIDDEN is True
    assert OFFLINE_STAGE_ORDER[0] is ProcessingStage.INGEST
    assert OFFLINE_STAGE_ORDER[-1] is ProcessingStage.CLEANUP
