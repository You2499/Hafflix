export type QualityBadges = {
  qualityStatus?: "met" | "review" | null;
  resolution: string | null;
  tierKey?: string | null;
  primaryWidth?: number | null;
  primaryHeight?: number | null;
  hdr: string | null;
  dolbyVision: boolean;
  audioChannels: number | null;
  audioLabel: string | null;
  fps: number | null;
  languages: string[];
};

export type CastMember = {
  name: string;
  character: string | null;
  profileUrl: string | null;
  order: number;
};

export type TitleTreatmentDisplay = {
  scale: number;
  x?: number | null;
  y?: number | null;
  w?: number | null;
  rot?: number | null;
};

export type LibraryAsset = {
  id: string;
  title: string;
  durationSeconds: number | null;
  posterUrl: string | null;
  titleTreatmentUrl?: string | null;
  titleTreatmentSourceUrl?: string | null;
  titleTreatmentDisplay?: TitleTreatmentDisplay | null;
  masterManifestUrl: string;
  quality: QualityBadges;
  releaseYear?: number | null;
  synopsis?: string | null;
  tagline?: string | null;
  genres?: string[];
  runtimeMin?: number | null;
  voteAverage?: number | null;
  backdropUrl?: string | null;
  cast?: CastMember[];
  isSpotlight?: boolean;
  creditsStartSeconds?: number | null;
  hasPostCredits?: boolean;
  postCreditStingers?: Array<{ startSeconds: number; endSeconds?: number | null }>;
  embedding?: number[] | null;
  thematic_rails?: string[];
  thematicRails?: string[];
  spotlight_chips?: SpotlightChip[];
  spotlightChips?: SpotlightChip[];
};

export type SpotlightChip = {
  text: string;
  icon: string;
};

export type ProcessingStage =
  | "INGEST"
  | "PROBE"
  | "INTEGRITY"
  | "TIMELINE"
  | "COLOR"
  | "AUDIO"
  | "SCENES"
  | "COMPLEXITY"
  | "THUMBNAILS"
  | "SUBTITLES"
  | "ENCODE_PLAN"
  | "QUALITY_SEARCH"
  | "VIDEO"
  | "AUDIO_DELIVERY"
  | "PACKAGE"
  | "HLS"
  | "TRICKPLAY"
  | "MANIFESTS"
  | "QC"
  | "BROWSER_QUALIFICATION"
  | "PUBLISH"
  | "CLEANUP";

export type ProcessingJobCard = {
  id: string;
  assetId: string;
  title: string;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
  currentStage: ProcessingStage | string;
  progressPercent: number;
  etaSeconds: number | null;
  elapsedSeconds?: number | null;
  createdAt?: string | null;
  playable: boolean;
  posterUrl?: string | null;
  backdropUrl?: string | null;
  titleTreatmentUrl?: string | null;
  titleTreatmentDisplay?: TitleTreatmentDisplay | null;
  metrics?: TelemetryMetrics;
};

export type JobStageRecord = {
  id: string;
  job_id: string;
  stage: string;
  status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED";
  progress_percent: number;
  started_at: string | null;
  finished_at: string | null;
  duration_seconds?: number | null;
  error_message: string | null;
};

export type TelemetryMetrics = {
  stage?: string | null;
  speed?: string | null;
  fps?: number | null;
  time?: string | null;
  bitrate_kbps?: number | null;
  frame?: number | null;
  vmaf?: number | null;
  vmaf_target?: number | null;
  step?: string | null;
  rendition?: string | null;
  rendition_index?: number | null;
  rendition_total?: number | null;
  rendition_percent?: number | null;
  stage_percent?: number | null;
  overall_percent?: number | null;
  eta_seconds?: number | null;
  eta_range?: [number, number] | null;
  elapsed_seconds?: number | null;
  scene?: string | null;
  scene_index?: number | null;
  scene_total?: number | null;
  chunk?: string | null;
  sheet?: string | null;
  sheet_index?: number | null;
  sheet_total?: number | null;
  frames_total?: number | null;
  motion_score?: number | null;
  detail_score?: number | null;
  combined_score?: number | null;
  stream?: string | null;
  stream_index?: number | null;
  stream_total?: number | null;
  fragments?: number | null;
  fragments_total?: number | null;
  family?: string | null;
};

export type SubtitleTrackPayload = {
  id: string;
  language: string;
  label: string;
  url: string;
  default: boolean;
};

export type PlaybackSource = {
  assetId: string;
  title: string;
  masterManifestUrl: string;
  mediaFamilyManifests: Partial<Record<MediaFamily, string>>;
  familyWidths?: Partial<Record<MediaFamily, number[]>>;
  subtitleUrls: string[];
  subtitles?: SubtitleTrackPayload[];
  iframeIndexUrl: string | null;
  thumbnailVttUrl?: string | null;
  quality: QualityBadges;
  posterUrl?: string | null;
  backdropUrl?: string | null;
  releaseYear?: number | null;
  runtimeMin?: number | null;
  synopsis?: string | null;
  creditsStartSeconds?: number | null;
  hasPostCredits?: boolean;
  postCreditStingers?: Array<{ start_seconds?: number; start?: number; end_seconds?: number | null; end?: number | null }>;
};

export type MediaFamily =
  | "dolby-vision-p5"
  | "dolby-vision-p8"
  | "av1-hdr10"
  | "hevc-hdr10"
  | "hevc-hlg"
  | "av1-sdr"
  | "hevc-sdr"
  | "h264-sdr";

export type BrowserCapability = {
  nativeHls: boolean;
  mse: boolean;
  h264: boolean;
  hevc: boolean;
  /** AV1 decode strings matched (sync); see av1Verified for proof. */
  av1?: boolean;
  hdr: boolean;
  dolbyVisionP5: boolean;
  dolbyVisionP8: boolean;
  maxWidth: number | null;
  maxHeight: number | null;
  modeLabel: string;
  /** PQ decode proven via decodingInfo (not just an HEVC string match). */
  hevcHdr?: boolean;
  /** HLG decode proven separately — HLG degrades gracefully, unlike PQ. */
  hevcHlg?: boolean;
  /** Smooth decode reported for the selected playback transport. */
  hevcVerified?: boolean;
  hevc4k?: boolean;
  h2644k?: boolean;
  /** AV1 verified through a media-source decode check. */
  av1Verified?: boolean;
  /** Firefox without verified HEVC decoding. */
  firefoxCapped?: boolean;
  /** False when probes timed out: family selection must prefer SDR-safe. */
  qualified?: boolean;
};

export type DatabaseStats = {
  database_file: string;
  db_size_bytes: number;
  wal_size_bytes: number;
  shm_size_bytes: number;
  total_size_bytes: number;
  library_size_bytes: number;
  assets_size_bytes?: number;
  staging_size_bytes?: number;
  counts: {
    assets: number;
    versions: number;
    jobs: number;
    stages: number;
    logs: number;
    source_files: number;
    video_renditions: number;
    audio_renditions: number;
    watch_progress: number;
  };
  jobs_by_status: {
    QUEUED: number;
    RUNNING: number;
    COMPLETED: number;
    FAILED: number;
    CANCELLED: number;
  };
  sqlite: {
    journal_mode: string;
    foreign_keys: boolean;
    busy_timeout_ms: number;
    page_count: number;
    page_size_bytes: number;
  };
};

export type DatabaseJob = {
  id: string;
  asset_id: string;
  asset_title: string;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
  current_stage: string;
  progress_percent: number;
  error_message: string | null;
  claimed_by: string | null;
  lease_expires_at: string | null;
  elapsed_seconds: number | null;
  created_at: string | null;
  updated_at: string | null;
};

export type StorageBreakdown = {
  total_disk_bytes: number;
  video_bytes: number;
  audio_bytes: number;
  trickplay_bytes: number;
  subtitles_bytes: number;
  extras_bytes: number;
  staging_bytes: number;
};

export type VideoRenditionInfo = {
  id: string;
  codec: string;
  width: number;
  height: number;
  resolution_label: string;
  aspect_ratio: string;
  fps?: number | null;
  bitrate_bps: number;
  hdr_format?: string | null;
  dolby_vision_profile?: string | null;
  size_bytes: number;
  ready: boolean;
};

export type AudioRenditionInfo = {
  id: string;
  codec: string;
  channels: number;
  channel_label: string;
  bitrate_bps: number;
  language?: string | null;
  size_bytes: number;
  ready: boolean;
};

export type SubtitleTrackInfo = {
  id: string;
  language: string;
  label: string;
  cue_count: number;
  valid: boolean;
};

export type DatabaseAsset = {
  id: string;
  title: string;
  state: string;
  duration_seconds: number | null;
  runtime_min?: number | null;
  release_year?: number | null;
  poster_url?: string | null;
  backdrop_url?: string | null;
  title_treatment_source_url?: string | null;
  quality_badges?: Record<string, unknown>;
  primary_aspect_ratio?: string;
  size_insight?: string;
  created_at: string | null;
  breakdown?: StorageBreakdown;
  video_renditions?: VideoRenditionInfo[];
  audio_renditions?: AudioRenditionInfo[];
  subtitles?: SubtitleTrackInfo[];
  trickplay_count?: number;
  versions: Array<{
    id: string;
    version: number;
    status?: string;
    source_exists: boolean;
    staging_exists: boolean;
    published_exists: boolean;
    published_path?: string | null;
    source_path: string;
    published_bytes?: number;
    staging_bytes?: number;
    source_bytes_live?: number;
    source_size_bytes?: number;
    disk_bytes?: number;
    healthy?: boolean;
  }>;
  estimated_size_bytes: number;
  published_bytes?: number;
  extras_bytes?: number;
  staging_area_bytes?: number;
};

export type OrphanRecord = {
  asset_id: string;
  asset_title: string;
  asset_state: string;
  version_id: string;
  version_number: number;
  reason?: string | null;
  severity?: string | null;
  safe_to_clean?: boolean;
  missing_paths: Array<{ type: string; path: string }>;
  related_job_ids: string[];
  related_job_statuses: string[];
};

export type OrphanWarning = {
  asset_id: string;
  asset_title: string;
  version_id: string;
  version_number: number;
  type: string;
  detail: string;
};

export type OrphanScanResult = {
  orphans_found: number;
  orphans: OrphanRecord[];
  warnings?: OrphanWarning[];
};
