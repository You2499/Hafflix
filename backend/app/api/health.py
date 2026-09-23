from fastapi import APIRouter

router = APIRouter(tags=["system"])


@router.api_route("/healthz", methods=["GET", "HEAD"])
@router.api_route("/api/v3/healthz", methods=["GET", "HEAD"])
def healthz() -> dict[str, str]:
    return {"status": "ok", "service": "cinema-v3"}

