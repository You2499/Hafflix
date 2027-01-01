from __future__ import annotations

from datetime import datetime
from enum import StrEnum

from typing import Any

from pydantic import BaseModel, ConfigDict, Field


def to_camel(value: str) -> str:
    head, *tail = value.split("_")
    return head + "".join(part.capitalize() for part in tail)


class ApiModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class AssetState(StrEnum):
    PROCESSING = "PROCESSING"
    READY = "READY"
    FAILED = "FAILED"


class JobStatus(StrEnum):
    QUEUED = "QUEUED"
    RUNNING = "RUNNING"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"
    CANCELLED = "CANCELLED"


class ProcessingStage(StrEnum):
    INGEST = "INGEST"
    PROBE = "PROBE"
    INTEGRITY = "INTEGRITY"
    TIMELINE = "TIMELINE"
    COLOR = "COLOR"
    AUDIO = "AUDIO"
    SCENES = "SCENES"
    COMPLEXITY = "COMPLEXITY"
    THUMBNAILS = "THUMBNAILS"
    SUBTITLES = "SUBTITLES"
    ENCODE_PLAN = "ENCODE_PLAN"
    QUALITY_SEARCH = "QUALITY_SEARCH"
    VIDEO = "VIDEO"
    AUDIO_DELIVERY = "AUDIO_DELIVERY"
    PACKAGE = "PACKAGE"
    HLS = "HLS"
    TRICKPLAY = "TRICKPLAY"
    MANIFESTS = "MANIFESTS"
    QC = "QC"
    BROWSER_QUALIFICATION = "BROWSER_QUALIFICATION"
    PUBLISH = "PUBLISH"
    CLEANUP = "CLEANUP"


class QualityBadges(ApiModel):
    quality_status: str | None = None
    resolution: str | None = None
    tier_key: str | None = None
    primary_width: int | None = None
    primary_height: int | None = None
    hdr: str | None = None
    dolby_vision: bool = False
    audio_channels: int | None = None
    audio_label: str | None = None
    fps: float | None = None
    languages: list[str] = Field(default_factory=list)


class CastPayload(ApiModel):
    name: str
    character: str | None = None
    profile_url: str | None = None
    order: int = 0


class StingerMark(ApiModel):
    start_seconds: float
    end_seconds: float | None = None


class EditorialChip(ApiModel):
    text: str
    icon: str


class LibraryAsset(ApiModel):
    id: str
    title: str
    duration_seconds: float | None = None
    poster_url: str | None = None
    title_treatment_url: str | None = None
    title_treatment_source_url: str | None = None
    title_treatment_display: TitleDisplay | None = None
    master_manifest_url: str
    quality: QualityBadges
    release_year: int | None = None
    synopsis: str | None = None
    tagline: str | None = None
    genres: list[str] = Field(default_factory=list)
    runtime_min: int | None = None
    vote_average: float | None = None
    backdrop_url: str | None = None
    cast: list[CastPayload] = Field(default_factory=list)
    is_spotlight: bool = False
    credits_start_seconds: float | None = None
    has_post_credits: bool = False
    post_credit_stingers: list[StingerMark] = Field(default_factory=list)
    embedding: list[float] | None = None
    thematic_rails: list[str] = Field(default_factory=list)
    spotlight_chips: list[EditorialChip] = Field(default_factory=list)


class AssetMetadataUpdate(ApiModel):
    title: str | None = None
    release_year: int | None = None
    synopsis: str | None = None
    poster_url: str | None = None
    spotlight_chips: list[EditorialChip] | None = None


class UpdateChipsPayload(ApiModel):
    chips: list[EditorialChip]


class ProcessingJobCard(ApiModel):
    id: str
    asset_id: str
    title: str
    status: JobStatus
    current_stage: ProcessingStage
    progress_percent: float
    eta_seconds: int | None = None
    elapsed_seconds: int | None = None
    created_at: datetime | None = None
    playable: bool = False
    poster_url: str | None = None
    backdrop_url: str | None = None
    title_treatment_url: str | None = None
    title_treatment_display: TitleDisplay | None = None


class SubtitleTrackPayload(ApiModel):
    id: str
    language: str
    label: str
    url: str
    default: bool = False


class TitleDisplay(ApiModel):
    """Overlay display geometry: fraction of the designed render width."""

    scale: float = 1.0
    # Optional overlay placement overrides (percent of the render surface).
    # x: left offset, y: bottom offset, w: overlay width. Null = each render
    # site's own default (cards center the overlay near the bottom).
    x: float | None = None
    y: float | None = None
    w: float | None = None
    rot: float | None = None


class PlaybackSource(ApiModel):
    asset_id: str
    title: str
    master_manifest_url: str
    media_family_manifests: dict[str, str] = Field(default_factory=dict)
    family_widths: dict[str, list[int]] = Field(default_factory=dict)
    subtitle_urls: list[str] = Field(default_factory=list)
    subtitles: list[SubtitleTrackPayload] = Field(default_factory=list)
    iframe_index_url: str | None = None
    thumbnail_vtt_url: str | None = None
    quality: QualityBadges
    poster_url: str | None = None
    backdrop_url: str | None = None
    release_year: int | None = None
    runtime_min: int | None = None
    synopsis: str | None = None
    credits_start_seconds: float | None = None
    has_post_credits: bool = False
    post_credit_stingers: list[dict[str, Any]] = Field(default_factory=list)

