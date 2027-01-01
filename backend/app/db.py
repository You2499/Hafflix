from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    create_engine,
    event,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship, sessionmaker

from app.config import settings


class Base(DeclarativeBase):
    pass


def utc_now() -> datetime:
    return datetime.now(UTC)


TERMINAL_JOB_STATUSES = frozenset({"COMPLETED", "FAILED", "CANCELLED"})


def job_elapsed_seconds(job: Any, now: datetime | None = None) -> int | None:
    """Active execution seconds a job took (or has taken so far).

    If stage records or pre-computed stage_elapsed_seconds are available,
    those active execution durations are summed so pauses/failures in between
    stages are excluded.
    Terminal states freeze at completion, so finished jobs stop ticking on
    admin screens. Returns None when creation time is unknown.
    """
    stage_dur = getattr(job, "stage_elapsed_seconds", None)
    if stage_dur is not None and stage_dur > 0:
        return int(stage_dur)

    created = getattr(job, "created_at", None)
    if created is None:
        return None
    if created.tzinfo is None:
        created = created.replace(tzinfo=UTC)
    moment = now or utc_now()

    # Sum active stage execution times if available
    stages = getattr(job, "stages", None)
    if stages:
        total = 0
        has_stage_times = False
        is_terminal = getattr(job, "status", None) in TERMINAL_JOB_STATUSES
        for s in stages:
            s_start = getattr(s, "started_at", None)
            s_finish = getattr(s, "finished_at", None)
            s_status = getattr(s, "status", None)
            if s_start is not None:
                if s_start.tzinfo is None:
                    s_start = s_start.replace(tzinfo=UTC)
                if s_finish is not None:
                    if s_finish.tzinfo is None:
                        s_finish = s_finish.replace(tzinfo=UTC)
                    total += max(0, int((s_finish - s_start).total_seconds()))
                    has_stage_times = True
                elif s_status == "RUNNING" and not is_terminal:
                    total += max(0, int((moment - s_start).total_seconds()))
                    has_stage_times = True
        if has_stage_times:
            return total

    # Fallback: wall-clock with terminal freeze
    if getattr(job, "status", None) in TERMINAL_JOB_STATUSES:
        end = getattr(job, "updated_at", None)
        if end is not None:
            if end.tzinfo is None:
                end = end.replace(tzinfo=UTC)
            moment = end
    return max(0, int((moment - created).total_seconds()))


class Asset(Base):
    __tablename__ = "assets"
    __table_args__ = (Index("ix_assets_state", "state"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    state: Mapped[str] = mapped_column(String(32), nullable=False, default="PROCESSING")
    duration_seconds: Mapped[float | None] = mapped_column(Float, nullable=True)
    source_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True, unique=True)
    poster_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    master_manifest_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    quality_badges_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    synopsis: Mapped[str | None] = mapped_column(Text, nullable=True)
    release_year: Mapped[int | None] = mapped_column(Integer, nullable=True)
    tagline: Mapped[str | None] = mapped_column(Text, nullable=True)
    runtime_min: Mapped[int | None] = mapped_column(Integer, nullable=True)
    genres_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    vote_average: Mapped[float | None] = mapped_column(Float, nullable=True)
    vote_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    tmdb_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    imdb_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    backdrop_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Credit-roll awareness (admin-marked, analysis-suggested): reaching
    # credits_start_seconds counts as story-complete — unless has_post_credits
    # is set, in which case only the true timeline end completes the title
    # (Marvel stingers live past the credits).
    credits_start_seconds: Mapped[float | None] = mapped_column(Float, nullable=True)
    has_post_credits: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Optional second timestamp: where the post-credit stinger sits. Purely
    # recorded truth for the admin (jump target); the completion rule only
    # needs has_post_credits + the timeline end.
    post_credits_at_seconds: Mapped[float | None] = mapped_column(Float, nullable=True)
    # Stinger list (JSON array of seconds): multiple post-credit scenes per
    # title. Canonical store; the single column above is legacy (read once
    # as a migration source, then ignored).
    post_credit_stingers_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    embedding_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    thematic_rails_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    spotlight_chips_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class CastMember(Base):
    __tablename__ = "cast_members"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    asset_id: Mapped[str] = mapped_column(
        ForeignKey("assets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    character: Mapped[str | None] = mapped_column(String(200), nullable=True)
    profile_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    cast_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class TunerTitle(Base):
    """Isolated Tuner pool: TMDB-only titles with supercharged docs + 256d vectors.

    Never joins Asset. Powers Tuner ranking + Acquisition Radar v2 only —
    catalog taste / spotlight must never read this table.
    """

    __tablename__ = "tuner_titles"

    tmdb_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    title: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    doc_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    dossier_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    embedding_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    model_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    sources_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    popularity: Mapped[float | None] = mapped_column(Float, nullable=True)
    embedded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class AssetVersion(Base):
    __tablename__ = "asset_versions"
    __table_args__ = (Index("ix_asset_versions_status", "status"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    asset_id: Mapped[str] = mapped_column(ForeignKey("assets.id", ondelete="CASCADE"), nullable=False, index=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    source_path: Mapped[str] = mapped_column(Text, nullable=False)
    staging_path: Mapped[str] = mapped_column(Text, nullable=False)
    published_path: Mapped[str | None] = mapped_column(Text, nullable=True)
    source_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="STAGED")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class SourceFile(Base):
    __tablename__ = "source_files"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    asset_version_id: Mapped[str] = mapped_column(
        ForeignKey("asset_versions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    original_name: Mapped[str] = mapped_column(String(500), nullable=False)
    path: Mapped[str] = mapped_column(Text, nullable=False)
    mime_type: Mapped[str | None] = mapped_column(String(200), nullable=True)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    immutable: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)


class ProcessingJob(Base):
    __tablename__ = "processing_jobs"
    __table_args__ = (
        Index("ix_processing_jobs_status", "status"),
        Index("ix_processing_jobs_claim", "status", "cancel_requested", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    asset_id: Mapped[str] = mapped_column(
        ForeignKey("assets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    asset_version_id: Mapped[str | None] = mapped_column(
        ForeignKey("asset_versions.id", ondelete="CASCADE"), nullable=True, index=True
    )
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="QUEUED")
    current_stage: Mapped[str] = mapped_column(String(64), nullable=False, default="INGEST")
    progress_percent: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    eta_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cancel_requested: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    attempt_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    max_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=3)
    claimed_by: Mapped[str | None] = mapped_column(String(128), nullable=True, index=True)
    lease_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class JobStage(Base):
    __tablename__ = "job_stages"
    __table_args__ = (
        UniqueConstraint("job_id", "stage", name="uq_job_stages_job_stage"),
        Index("ix_job_stages_job_status", "job_id", "status"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    job_id: Mapped[str] = mapped_column(
        ForeignKey("processing_jobs.id", ondelete="CASCADE"), nullable=False, index=True
    )
    stage: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="PENDING")
    progress_percent: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    checkpoint_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")


class JobLog(Base):
    __tablename__ = "job_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    job_id: Mapped[str] = mapped_column(
        ForeignKey("processing_jobs.id", ondelete="CASCADE"), nullable=False, index=True
    )
    stage: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    level: Mapped[str] = mapped_column(String(16), nullable=False, default="INFO")
    message: Mapped[str] = mapped_column(Text, nullable=False)
    payload_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class VideoRendition(Base):
    __tablename__ = "video_renditions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    asset_version_id: Mapped[str] = mapped_column(
        ForeignKey("asset_versions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    codec: Mapped[str] = mapped_column(String(64), nullable=False)
    width: Mapped[int] = mapped_column(Integer, nullable=False)
    height: Mapped[int] = mapped_column(Integer, nullable=False)
    fps: Mapped[float] = mapped_column(Float, nullable=False)
    bitrate_bps: Mapped[int] = mapped_column(Integer, nullable=False)
    average_bitrate_bps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    peak_bitrate_bps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    hdr_format: Mapped[str | None] = mapped_column(String(64), nullable=True)
    dolby_vision_profile: Mapped[str | None] = mapped_column(String(32), nullable=True)
    pixel_format: Mapped[str | None] = mapped_column(String(32), nullable=True)
    path: Mapped[str] = mapped_column(Text, nullable=False)
    ready: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class AudioRendition(Base):
    __tablename__ = "audio_renditions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    asset_version_id: Mapped[str] = mapped_column(
        ForeignKey("asset_versions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    codec: Mapped[str] = mapped_column(String(64), nullable=False)
    channels: Mapped[int] = mapped_column(Integer, nullable=False)
    sample_rate_hz: Mapped[int] = mapped_column(Integer, nullable=False)
    bitrate_bps: Mapped[int] = mapped_column(Integer, nullable=False)
    language: Mapped[str | None] = mapped_column(String(32), nullable=True)
    role: Mapped[str] = mapped_column(String(32), nullable=False, default="main")
    source_faithful: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    path: Mapped[str] = mapped_column(Text, nullable=False)
    ready: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class SubtitleTrack(Base):
    __tablename__ = "subtitle_tracks"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    asset_version_id: Mapped[str] = mapped_column(
        ForeignKey("asset_versions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    language: Mapped[str] = mapped_column(String(32), nullable=False)
    label: Mapped[str] = mapped_column(String(200), nullable=False)
    default_track: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    source_path: Mapped[str] = mapped_column(Text, nullable=False)
    webvtt_path: Mapped[str] = mapped_column(Text, nullable=False)
    cue_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    valid: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class Scene(Base):
    __tablename__ = "scenes"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    asset_version_id: Mapped[str] = mapped_column(
        ForeignKey("asset_versions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    ordinal: Mapped[int] = mapped_column(Integer, nullable=False)
    start_seconds: Mapped[float] = mapped_column(Float, nullable=False)
    end_seconds: Mapped[float] = mapped_column(Float, nullable=False)
    complexity: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)


class ThumbnailSet(Base):
    __tablename__ = "thumbnail_sets"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    asset_version_id: Mapped[str] = mapped_column(
        ForeignKey("asset_versions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    atlas_path: Mapped[str] = mapped_column(Text, nullable=False)
    index_path: Mapped[str] = mapped_column(Text, nullable=False)
    width: Mapped[int] = mapped_column(Integer, nullable=False)
    height: Mapped[int] = mapped_column(Integer, nullable=False)
    interval_seconds: Mapped[float] = mapped_column(Float, nullable=False)
    ready: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    entries: Mapped[list[ThumbnailEntry]] = relationship(
        "ThumbnailEntry", back_populates="thumbnail_set", cascade="all, delete-orphan"
    )


class ThumbnailEntry(Base):
    __tablename__ = "thumbnail_entries"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    thumbnail_set_id: Mapped[str] = mapped_column(
        ForeignKey("thumbnail_sets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    time_seconds: Mapped[float] = mapped_column(Float, nullable=False)
    x: Mapped[int] = mapped_column(Integer, nullable=False)
    y: Mapped[int] = mapped_column(Integer, nullable=False)
    width: Mapped[int] = mapped_column(Integer, nullable=False)
    height: Mapped[int] = mapped_column(Integer, nullable=False)
    score: Mapped[float] = mapped_column(Float, nullable=False)

    thumbnail_set: Mapped[ThumbnailSet] = relationship("ThumbnailSet", back_populates="entries")


class IFrameSet(Base):
    __tablename__ = "iframe_sets"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    asset_version_id: Mapped[str] = mapped_column(
        ForeignKey("asset_versions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    playlist_path: Mapped[str] = mapped_column(Text, nullable=False)
    interval_seconds: Mapped[float] = mapped_column(Float, nullable=False)
    ready: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class QCReport(Base):
    __tablename__ = "qc_reports"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    asset_version_id: Mapped[str] = mapped_column(
        ForeignKey("asset_versions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    passed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    report_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class PlaybackQualification(Base):
    __tablename__ = "playback_qualifications"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    asset_version_id: Mapped[str] = mapped_column(
        ForeignKey("asset_versions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    browser: Mapped[str] = mapped_column(String(32), nullable=False)
    platform: Mapped[str] = mapped_column(String(64), nullable=False)
    capability_family: Mapped[str] = mapped_column(String(128), nullable=False)
    passed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    evidence_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")


class WatchProgress(Base):
    __tablename__ = "watch_progress"
    __table_args__ = (
        UniqueConstraint("user_id", "asset_id", name="uq_watch_progress_user_asset"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    asset_id: Mapped[str] = mapped_column(
        ForeignKey("assets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    position_seconds: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    duration_seconds: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    completed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class PlaybackTelemetry(Base):
    __tablename__ = "playback_telemetry"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    asset_id: Mapped[str] = mapped_column(
        ForeignKey("assets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    session_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    event: Mapped[str] = mapped_column(String(64), nullable=False)
    position_seconds: Mapped[float | None] = mapped_column(Float, nullable=True)
    payload_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


Path(settings.library_root).mkdir(parents=True, exist_ok=True)
Path(settings.database_path).parent.mkdir(parents=True, exist_ok=True)
_engine = create_engine(
    settings.resolved_database_url(),
    future=True,
    pool_pre_ping=True,
    connect_args={"check_same_thread": False, "timeout": 60.0},
)


@event.listens_for(_engine, "connect")
def _set_sqlite_pragma(dbapi_connection: Any, connection_record: Any) -> None:
    cursor = dbapi_connection.cursor()
    try:
        cursor.execute("PRAGMA foreign_keys=ON")
        if cursor.execute("PRAGMA foreign_keys").fetchone() != (1,):
            raise RuntimeError("SQLite foreign key enforcement is required")
    finally:
        cursor.close()
    try:
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA busy_timeout=60000")
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.execute("PRAGMA cache_size=-64000")
        cursor.execute("PRAGMA temp_store=MEMORY")
    except Exception:
        pass
    finally:
        cursor.close()


SessionLocal = sessionmaker(bind=_engine, expire_on_commit=False, autoflush=False)


def initialize_database() -> None:
    Base.metadata.create_all(_engine)
    _ensure_tmdb_columns()
    _ensure_credits_columns()
    _ensure_embedding_columns()
    _ensure_tuner_columns()
    _repair_library_root()


def _ensure_tmdb_columns() -> None:
    """Idempotent additive migration for pre-TMDB databases.

    ``create_all`` never adds columns to existing tables, so backfill the
    TMDB fields (and the cast table, via create_all above) without touching
    any existing row.
    """

    import sqlalchemy

    statements = [
        "ALTER TABLE assets ADD COLUMN tagline TEXT",
        "ALTER TABLE assets ADD COLUMN runtime_min INTEGER",
        "ALTER TABLE assets ADD COLUMN genres_json TEXT NOT NULL DEFAULT '[]'",
        "ALTER TABLE assets ADD COLUMN vote_average FLOAT",
        "ALTER TABLE assets ADD COLUMN vote_count INTEGER",
        "ALTER TABLE assets ADD COLUMN tmdb_id INTEGER",
        "ALTER TABLE assets ADD COLUMN imdb_id VARCHAR(32)",
        "ALTER TABLE assets ADD COLUMN backdrop_url TEXT",
        "CREATE INDEX IF NOT EXISTS ix_assets_tmdb_id ON assets (tmdb_id)",
    ]
    with _engine.begin() as connection:
        for statement in statements:
            try:
                connection.execute(sqlalchemy.text(statement))
            except Exception:
                continue


def _ensure_credits_columns() -> None:
    """Idempotent additive migration for credit-roll awareness.

    Same pattern as the TMDB backfill: ``create_all`` never adds columns to
    existing tables, so ALTER past them without touching any row. Unmarked
    titles keep NULL/False, which the completion rules treat as "unknown"
    (legacy positional behavior).
    """

    import sqlalchemy

    statements = [
        "ALTER TABLE assets ADD COLUMN credits_start_seconds FLOAT",
        "ALTER TABLE assets ADD COLUMN has_post_credits BOOLEAN NOT NULL DEFAULT 0",
        "ALTER TABLE assets ADD COLUMN post_credits_at_seconds FLOAT",
        "ALTER TABLE assets ADD COLUMN post_credit_stingers_json TEXT NOT NULL DEFAULT '[]'",
    ]
    with _engine.begin() as connection:
        for statement in statements:
            try:
                connection.execute(sqlalchemy.text(statement))
            except Exception:
                continue


def _ensure_embedding_columns() -> None:
    """Idempotent additive migration for EmbeddingGemma 2 semantic vectors & thematic rails."""
    import sqlalchemy

    statements = [
        "ALTER TABLE assets ADD COLUMN embedding_json TEXT",
        "ALTER TABLE assets ADD COLUMN thematic_rails_json TEXT NOT NULL DEFAULT '[]'",
        "ALTER TABLE assets ADD COLUMN spotlight_chips_json TEXT NOT NULL DEFAULT '[]'",
    ]
    with _engine.begin() as connection:
        for statement in statements:
            try:
                connection.execute(sqlalchemy.text(statement))
            except Exception:
                continue


def _ensure_tuner_columns() -> None:
    """Idempotent migration for the isolated Tuner pool (create_all covers fresh DBs)."""
    import sqlalchemy

    statements = [
        "ALTER TABLE tuner_titles ADD COLUMN doc_text TEXT",
        "ALTER TABLE tuner_titles ADD COLUMN dossier_json TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE tuner_titles ADD COLUMN embedding_json TEXT",
        "ALTER TABLE tuner_titles ADD COLUMN model_id VARCHAR(128)",
        "ALTER TABLE tuner_titles ADD COLUMN sources_json TEXT NOT NULL DEFAULT '[]'",
        "ALTER TABLE tuner_titles ADD COLUMN popularity FLOAT",
        "ALTER TABLE tuner_titles ADD COLUMN embedded_at TIMESTAMP",
    ]
    with _engine.begin() as connection:
        for statement in statements:
            try:
                connection.execute(sqlalchemy.text(statement))
            except Exception:
                continue


# Absolute-path columns that may still point under the pre-flatten
# ``moviev3/`` tree. Repaired idempotently at boot: a value is rewritten
# only when the old path is gone AND the rewritten path exists (plain
# file columns) — so the repair can neither invent nor destroy locations.
_PATH_COLUMNS: tuple[tuple[str, str], ...] = (
    ("asset_versions", "source_path"),
    ("asset_versions", "staging_path"),
    ("asset_versions", "published_path"),
    ("source_files", "path"),
    ("video_renditions", "path"),
    ("audio_renditions", "path"),
    ("subtitle_tracks", "source_path"),
    ("subtitle_tracks", "webvtt_path"),
    ("thumbnail_sets", "atlas_path"),
    ("thumbnail_sets", "index_path"),
    ("iframe_sets", "playlist_path"),
    ("qc_reports", "report_json"),
)

_OLD_SEGMENT = "/moviev3/"


def rewrite_library_root(value: object) -> str | None:
    """Return the value with every stale ``/moviev3/`` segment removed, or
    None when the value should be left untouched."""
    if not isinstance(value, str) or _OLD_SEGMENT not in value:
        return None
    return value.replace(_OLD_SEGMENT, "/")


def _repair_library_root() -> int:
    """Fix stale absolute paths left by the repo flatten (moviev3/ → root).

    Returns the number of rows rewritten. Safe to run on every boot:
    file columns rewrite only when old-missing AND new-present; the
    qc_reports JSON blob rewrites textually (substring swap preserves
    JSON validity). Missing tables/columns (old DBs) are skipped.
    """
    import os

    import sqlalchemy

    fixed = 0
    with _engine.begin() as connection:
        for table, column in _PATH_COLUMNS:
            try:
                rows = connection.execute(
                    sqlalchemy.text(
                        f'SELECT rowid AS rid, "{column}" AS val FROM "{table}" '
                        f'WHERE "{column}" LIKE :pattern'
                    ),
                    {"pattern": f"%{_OLD_SEGMENT}%"},
                ).all()
            except Exception:
                continue
            for row in rows:
                new_value = rewrite_library_root(row.val)
                if new_value is None or new_value == row.val:
                    continue
                if table != "qc_reports" and (
                    os.path.exists(row.val) or not os.path.exists(new_value)
                ):
                    continue
                connection.execute(
                    sqlalchemy.text(
                        f'UPDATE "{table}" SET "{column}" = :val WHERE rowid = :rid'
                    ),
                    {"val": new_value, "rid": row.rid},
                )
                fixed += 1
    return fixed


def serialize_json(value: Any) -> str:
    import json

    return json.dumps(value, separators=(",", ":"), sort_keys=True)
