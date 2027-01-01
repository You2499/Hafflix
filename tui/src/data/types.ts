export type JobStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';

export interface ProcessingJob {
  id: string;
  asset_id: string | null;
  asset_version_id: string | null;
  status: JobStatus;
  current_stage: string;
  progress_percent: number;
  eta_seconds: number | null;
  stage_elapsed_seconds?: number | null;
  elapsed_seconds?: number | null;
  error_message: string | null;
  claimed_by: string | null;
  lease_active?: 0 | 1;
  created_at: string;
  updated_at: string;
  title: string | null;
}

export interface JobStage {
  id?: string;
  job_id?: string;
  stage: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  progress_percent: number;
  started_at?: string | null;
  finished_at?: string | null;
  duration_seconds?: number | null;
  error_message?: string | null;
  checkpoint_json?: string | null;
}

export interface VideoRendition {
  id: string;
  asset_version_id: string;
  codec: string;
  width: number;
  height: number;
  fps?: number | null;
  bitrate_bps: number;
  average_bitrate_bps?: number | null;
  peak_bitrate_bps?: number | null;
  hdr_format?: string | null;
  dolby_vision_profile?: string | null;
  pixel_format?: string | null;
  path?: string | null;
  ready: number; // 0 or 1
}

export interface JobLog {
  id: number;
  job_id: string;
  stage: string;
  level: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR' | 'SUCCESS';
  message: string;
  payload_json?: string | null;
  created_at: string;
}

export interface NetworkLogEntry {
  timestamp: string;
  source: 'HLS VIDEO' | 'HLS AUDIO' | 'HLS MANIFEST' | 'HLS THUMB' | 'SUBTITLE' | 'API' | 'HTTP' | 'FUNNEL' | 'TUNNEL';
  level: 'INFO' | 'WARN' | 'ERROR' | 'SUCCESS';
  method?: string;
  path?: string;
  ip?: string;
  status?: number;
  message?: string;
  raw: string;
}

export interface TunnelLogEntry {
  timestamp: string;
  message: string;
  raw: string;
}

export type FunnelLogEntry = TunnelLogEntry;

export interface ServeInfo {
  gatewayUrl: string;
  tunnelUrl: string | null;
  tunnelStatus: 'SERVING' | 'DOWN' | 'UNKNOWN';
  funnelUrl: string | null;
  funnelStatus: 'SERVING' | 'DOWN' | 'UNKNOWN';
  edgeProvider: string;
  tailnet: string | null;
  nodeName: string | null;
  nodeOnline: boolean;
  localDevUrl: string;
  adminUrl: string;
  backendDocsUrl: string;
}


export interface TelemetryMetrics {
  speed?: string;
  speed_float?: number;
  fps?: number;
  bitrate_kbps?: number;
  target_bitrate_kbps?: number;
  vmaf?: number;
  frame?: number;
  time?: string;
  codec?: string;
  width?: number;
  height?: number;
  rung_index?: number;
  rendition_index?: number;
  rendition_total?: number;
  rendition?: string;
  step?: string;
  elapsed_seconds?: number;
  eta_seconds?: number;
  eta_range?: [number, number] | null;
  overall_percent?: number;
}

export interface SystemHealth {
  backendOk: boolean;
  backendLatencyMs: number | null;
  workerActive: boolean;
  dbOk: boolean;
  totalJobs: number;
  runningJobs: number;
  completedJobs: number;
  failedJobs: number;
  totalTitles: number;
}
