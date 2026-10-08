from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.assets import router as assets_router
from app.api.database import router as database_router
from app.api.docs import router as docs_router
from app.api.health import router as health_router
from app.api.ingest import router as ingest_router
from app.api.library import router as library_router
from app.api.media import router as media_router
from app.api.playback import router as playback_router
from app.api.processing import router as processing_router
from app.api.title_treatment import router as title_treatment_router
from app.api.tmdb import router as tmdb_router
from app.api.watch import router as watch_router
from app.config import settings
from app.db import SessionLocal, initialize_database
from app.worker.reconciliation import reconcile_publication_intents, reconcile_startup


class _DropHealthzFilter(logging.Filter):
    """Keep uvicorn access logs useful: the TUI polls /healthz every ~1.5s
    and the network pane parses backend.log for HLS/API traffic, so health
    checks are pure noise while every media request must stay logged."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            return "/healthz" not in record.getMessage()
        except Exception:
            return True


def silence_healthz_access_log() -> None:
    for logger_name in ("uvicorn.access",):
        logger = logging.getLogger(logger_name)
        if not any(isinstance(f, _DropHealthzFilter) for f in logger.filters):
            logger.addFilter(_DropHealthzFilter())


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    from app.worker.broker import log_broker

    silence_healthz_access_log()
    log_broker.reset_shutdown()
    with SessionLocal() as session:
        reconcile_startup(session)
        reconcile_publication_intents(session)
    try:
        yield
    finally:
        log_broker.shutdown()


OPENAPI_TAGS = [
    {"name": "health", "description": "System health, worker liveness, and pipeline readiness."},
    {"name": "library", "description": "Catalog discovery, featured titles, and movie metadata."},
    {"name": "playback", "description": "Multi-bitrate HLS stream negotiation and playback session routing."},
    {"name": "media", "description": "Ultra-low latency HLS byte-range streaming gateway and asset packages."},
    {"name": "processing", "description": "Offline transcode jobs, multi-rung ladder stages, and progress telemetry."},
    {"name": "ingest", "description": "Raw media ingestion, audio/video stream probing, and integrity validation."},
    {"name": "assets", "description": "Asset version management, published renditions, and subtitle tracks."},
    {"name": "watch", "description": "Playhead persistence, resume markers, and continue watching queues."},
    {"name": "title-treatment", "description": "Dynamic typography, backdrop treatment, and logo artwork."},
    {"name": "tmdb", "description": "The Movie Database (TMDb) catalog enrichment and poster artwork."},
    {"name": "database", "description": "Operational SQLite database maintenance and reconciliation."},
]


def create_app() -> FastAPI:
    initialize_database()
    app = FastAPI(
        title="Hafflix API",
        description="High-performance cinema streaming, distributed transcode ladder, and media delivery platform.",
        version=settings.backend_version,
        openapi_tags=OPENAPI_TAGS,
        docs_url=None,
        redoc_url=None,
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=r"^https?://.*$",
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS", "HEAD"],
        allow_headers=[
            "Authorization",
            "Content-Type",
            "Accept",
            "X-User-ID",
            "Range",
        ],
        expose_headers=["Content-Range", "Accept-Ranges", "Content-Length"],
    )
    app.include_router(docs_router)
    app.include_router(health_router)
    app.include_router(database_router)
    app.include_router(assets_router)
    app.include_router(library_router)
    app.include_router(playback_router)
    app.include_router(processing_router)
    app.include_router(ingest_router)
    app.include_router(title_treatment_router)
    app.include_router(tmdb_router)
    app.include_router(watch_router)
    app.include_router(media_router)
    return app


app = create_app()
