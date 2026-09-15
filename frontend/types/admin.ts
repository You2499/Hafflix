// frontend/types/admin.ts

export type PipelineState = "IDLE" | "RUNNING" | "STOPPING" | "STOPPED" | "FAILED" | "COMPLETED";

export interface PipelineStatus {
  state: PipelineState;
  stage: string;
  progress: number;
  overall_pct?: number;
  speed: string;
  runtime_seconds: number;
  pid: number | null;
  current_file: string | null;
  fps?: number;
  sub_step?: string | null;
  sub_step_id?: string | null;
  sub_step_name?: string | null;
  rendition?: string | null;
  rendition_pct?: number;
  eta_str?: string | null;
  stage_eta_str?: string | null;
  eta_s?: number;
  active_segment?: number | null;
  total_segments?: number | null;
  active_item?: number | null;
  total_items?: number | null;
  item_unit?: string;
}

export interface StorageMetric {
  path: string;
  bytes: number;
  mb: number;
}

export interface StorageBreakdown {
  models: StorageMetric;
  cache: StorageMetric;
  media: StorageMetric;
  uploads: StorageMetric;
  disk: {
    free_bytes: number;
    free_gb: number;
    total_bytes: number;
    total_gb: number;
  };
}

export interface SubtitleTrackInfo {
  index: number;
  codec: string;
  language: string;
  title: string;
  is_default: boolean;
  is_forced: boolean;
  is_text: boolean;
  is_bitmap: boolean;
}

export interface SubtitleStatus {
  has_external: boolean;
  external_filename: string | null;
  embedded_count: number;
  embedded_tracks: SubtitleTrackInfo[];
  has_text_subtitle: boolean;
}

export interface UploadedFile {
  filename: string;
  stem: string;
  bytes: number;
  mb: number;
  created_at: number;
  is_processed: boolean;
  subtitles?: SubtitleStatus;
}

export interface ModelInfo {
  name: string;
  target_path: string;
  exists: boolean;
  size_bytes: number;
  size_mb: number;
  is_valid: boolean;
  status: "ready" | "missing" | "corrupt";
  description: string;
  category?: string;
  file_count?: number;
}

export interface ModelDownloadTelemetry {
  is_downloading: boolean;
  current_model: string | null;
  current_file: string | null;
  model_name?: string | null;
  percent: number;
  overall_percent: number;
  downloaded_bytes: number;
  total_bytes: number;
  speed_mbps: number;
  eta_seconds: number;
}

export interface LogEntry {
  id?: number;
  timestamp: string;
  time_epoch: number;
  level: "INFO" | "WARN" | "ERROR" | "SUCCESS";
  message: string;
  stage: string;
  payload?: any;
}

export interface PurgeResult {
  status: "success" | "blocked" | "error";
  target: string;
  purged_directories: string[];
  bytes_freed: number;
  mb_freed: number;
  duration_ms: number;
  message: string;
}
