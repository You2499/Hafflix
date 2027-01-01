import type { JobLog, ProcessingJob, TelemetryMetrics } from './types.js';

const PROGRESS_RE = /\[(?<idx>\d+)\/(?<total>\d+)\]\s+(?<codec>[A-Za-z0-9]+)\s+(?<width>\d+)x(?<height>\d+):\s*(?<pct>[\d.]+)%/;
const SPEED_RE = /Speed:\s*([\d.]+x)/;
const FPS_RE = /\|\s*([\d.]+)\s*fps/;
const BITRATE_RE = /([\d,]+)\s*kbps/;
const FRAME_RE = /Frame\s*#([\d,]+)/;
const TIME_RE = /Time:\s*([\d:.]+)/;

export function parseProgressLine(message: string): Partial<TelemetryMetrics> | null {
  const match = PROGRESS_RE.exec(message);
  if (!match || !match.groups) return null;

  const out: Partial<TelemetryMetrics> = {
    rung_index: parseInt(match.groups.idx, 10),
    rendition_total: parseInt(match.groups.total, 10),
    codec: match.groups.codec.toUpperCase(),
    width: parseInt(match.groups.width, 10),
    height: parseInt(match.groups.height, 10),
    overall_percent: parseFloat(match.groups.pct),
  };

  const speedMatch = SPEED_RE.exec(message);
  if (speedMatch) out.speed = speedMatch[1];

  const fpsMatch = FPS_RE.exec(message);
  if (fpsMatch) out.fps = parseFloat(fpsMatch[1]);

  const bitrateMatch = BITRATE_RE.exec(message);
  if (bitrateMatch) out.bitrate_kbps = parseFloat(bitrateMatch[1].replace(/,/g, ''));

  const frameMatch = FRAME_RE.exec(message);
  if (frameMatch) out.frame = parseInt(frameMatch[1].replace(/,/g, ''), 10);

  const timeMatch = TIME_RE.exec(message);
  if (timeMatch) out.time = timeMatch[1];

  return out;
}

export function extractLatestMetrics(logs: JobLog[]): TelemetryMetrics {
  const result: TelemetryMetrics = {};

  // Check payload_json first (structured)
  for (let i = logs.length - 1; i >= 0; i--) {
    const log = logs[i];
    if (log.payload_json) {
      try {
        const payload = JSON.parse(log.payload_json);
        if (typeof payload === 'object' && payload !== null) {
          if (payload.speed && !result.speed) result.speed = payload.speed;
          if (payload.fps !== undefined && !result.fps) result.fps = payload.fps;
          if (payload.bitrate_kbps !== undefined && !result.bitrate_kbps) result.bitrate_kbps = payload.bitrate_kbps;
          if (payload.target_bitrate_kbps !== undefined && !result.target_bitrate_kbps) result.target_bitrate_kbps = payload.target_bitrate_kbps;
          if (payload.frame !== undefined && !result.frame) result.frame = payload.frame;
          if (payload.time && !result.time) result.time = payload.time;
          if (payload.rendition && !result.rendition) result.rendition = payload.rendition;
          if (payload.rendition_index && !result.rendition_index) result.rendition_index = payload.rendition_index;
          if (payload.rendition_total && !result.rendition_total) result.rendition_total = payload.rendition_total;
          if ("eta_range" in payload && result.eta_range === undefined) result.eta_range = payload.eta_range;
          if (payload.step && !result.step) result.step = payload.step;
          if (payload.eta_seconds !== undefined && !result.eta_seconds) result.eta_seconds = payload.eta_seconds;
          if (payload.elapsed_seconds !== undefined && !result.elapsed_seconds) result.elapsed_seconds = payload.elapsed_seconds;
        }
      } catch {
        // ignore
      }
    }
  }

  // Regex scan over recent log messages
  for (let i = logs.length - 1; i >= 0; i--) {
    const logText = logs[i]?.message || '';
    const parsed = parseProgressLine(logText);
    if (parsed) {
      if (!result.speed && parsed.speed) result.speed = parsed.speed;
      if (!result.fps && parsed.fps) result.fps = parsed.fps;
      if (!result.bitrate_kbps && parsed.bitrate_kbps) result.bitrate_kbps = parsed.bitrate_kbps;
      if (!result.frame && parsed.frame) result.frame = parsed.frame;
      if (!result.codec && parsed.codec) result.codec = parsed.codec;
      if (!result.width && parsed.width) result.width = parsed.width;
      if (!result.height && parsed.height) result.height = parsed.height;
      if (!result.rendition_index && parsed.rung_index) result.rendition_index = parsed.rung_index;
      if (!result.rendition_total && parsed.rendition_total) result.rendition_total = parsed.rendition_total;
      break;
    }
  }

  return result;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || isNaN(seconds) || seconds <= 0) {
    return '--';
  }
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;

  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${secs}s`;
}

export function computeJobElapsedSeconds(job: ProcessingJob | null | undefined): number | null {
  if (!job) return null;

  // 1. Authoritative active stage duration from database if present
  if (job.stage_elapsed_seconds != null && job.stage_elapsed_seconds > 0) {
    return Math.round(job.stage_elapsed_seconds);
  }

  // 2. Pre-computed elapsed_seconds if available
  if (job.elapsed_seconds != null && job.elapsed_seconds > 0) {
    return Math.round(job.elapsed_seconds);
  }

  // 3. Queued jobs have not started yet
  if (job.status === 'QUEUED') {
    return 0;
  }

  // 4. Timestamp-based calculation: freeze on terminal states
  if (!job.created_at) return null;
  try {
    const start = new Date(job.created_at.endsWith('Z') ? job.created_at : `${job.created_at}Z`).getTime();
    if (isNaN(start)) return null;

    if (job.status === 'COMPLETED' || job.status === 'FAILED' || job.status === 'CANCELLED') {
      const endStr = job.updated_at || job.created_at;
      const end = new Date(endStr.endsWith('Z') ? endStr : `${endStr}Z`).getTime();
      return Math.max(0, Math.floor((end - start) / 1000));
    }

    // RUNNING status
    return Math.max(0, Math.floor((Date.now() - start) / 1000));
  } catch {
    return null;
  }
}

export function formatJobElapsed(job: ProcessingJob | null | undefined): string {
  if (!job) return '--';
  if (job.status === 'QUEUED') return '--';
  const sec = computeJobElapsedSeconds(job);
  if (sec === null || sec === undefined) return '--';
  if (sec === 0) return '0s';
  return formatDuration(sec);
}

export function formatElapsedFromDate(
  dateStr: string | null | undefined,
  status?: string | null,
  updatedStr?: string | null
): string {
  if (!dateStr) return '--';
  if (status === 'QUEUED') return '--';
  try {
    const start = new Date(dateStr.endsWith('Z') ? dateStr : `${dateStr}Z`).getTime();
    if (isNaN(start)) return '--';
    if (status === 'COMPLETED' || status === 'FAILED' || status === 'CANCELLED') {
      const endStr = updatedStr || dateStr;
      const end = new Date(endStr.endsWith('Z') ? endStr : `${endStr}Z`).getTime();
      const diffSec = Math.max(0, Math.floor((end - start) / 1000));
      return formatDuration(diffSec);
    }
    const diffSec = Math.max(0, Math.floor((Date.now() - start) / 1000));
    return formatDuration(diffSec);
  } catch {
    return '--';
  }
}

export function formatBitrate(kbps: number | null | undefined): string {
  if (!kbps || isNaN(kbps)) return '--';
  if (kbps >= 1000) {
    return `${(kbps / 1000).toFixed(2)} Mbps`;
  }
  return `${Math.round(kbps)} kbps`;
}

export function resolveEngine(codec?: string | null, isDarwin = true): string {
  const c = (codec || '').toUpperCase();
  if (c.includes('H264') || c.includes('HEVC')) {
    return isDarwin ? 'VT HW (Apple Silicon)' : 'x265 / x264 CPU';
  }
  if (c.includes('AV1')) {
    return 'SVT-AV1 CPU';
  }
  return 'FFmpeg Engine';
}
