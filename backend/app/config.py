from __future__ import annotations

import os
from pathlib import Path

from pydantic import computed_field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


def _default_input_dir() -> Path:
    env_val = os.getenv("CINEMA_INPUT_DIR")
    if env_val:
        return Path(env_val).resolve()
    # Check parent dir (e.g. /movie/data/input) first
    parent_input = Path(__file__).resolve().parent.parent.parent.parent / "data" / "input"
    if parent_input.exists():
        return parent_input
    # Check current dir (e.g. /movie/data/input)
    local_input = Path(__file__).resolve().parent.parent.parent / "data" / "input"
    return local_input


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="CINEMA_", extra="ignore", env_file=".env", env_file_encoding="utf-8")

    environment: str = "development"
    library_root: Path = Path("./cinema/library")
    database_url: str | None = None
    backend_version: str = "3.0.0"
    ffmpeg_binary: str = "ffmpeg"
    ffprobe_binary: str = "ffprobe"
    shaka_packager_binary: str = "packager"
    worker_concurrency: int = 1
    segment_duration_seconds: float = 6.0
    input_dir: Path = _default_input_dir()
    backend_origin: str = "http://127.0.0.1:8000"
    public_media_url: str = "/media"
    tmdb_api_key: str | None = None
    tmdb_read_token: str | None = None
    playback_secret: str | None = None

    @model_validator(mode="after")
    def _anchor_paths(self) -> Settings:
        # Resolve relative to the backend directory, not process CWD, so
        # running CLI commands from root vs backend never forks databases.
        backend_dir = Path(__file__).resolve().parent.parent
        lib_root = Path(self.library_root)
        if not lib_root.is_absolute():
            lib_root = (backend_dir / lib_root).resolve()
        else:
            lib_root = lib_root.resolve()
        object.__setattr__(self, "library_root", lib_root)
        object.__setattr__(self, "input_dir", Path(self.input_dir).resolve())
        return self

    @computed_field
    @property
    def database_path(self) -> Path:
        return self.library_root.parent / "cinema.db"

    def resolved_database_url(self) -> str:
        return self.database_url or f"sqlite:///{self.database_path}"


settings = Settings()
