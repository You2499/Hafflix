from fastapi import APIRouter

router = APIRouter(tags=["system"])


@router.get("/healthz")
@router.head("/healthz")
@router.get("/api/v3/healthz")
@router.head("/api/v3/healthz")
def healthz() -> dict[str, str]:
    return {"status": "ok", "service": "cinema-v3"}

