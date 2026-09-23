from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.assets import router as assets_router
from app.api.database import router as database_router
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


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    from app.worker.broker import log_broker

    log_broker.reset_shutdown()
    with SessionLocal() as session:
        reconcile_startup(session)
        reconcile_publication_intents(session)
    try:
        yield
    finally:
        log_broker.shutdown()


def create_app() -> FastAPI:
    initialize_database()
    app = FastAPI(
        title="Cinema v3",
        version=settings.backend_version,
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
