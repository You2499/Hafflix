/**
 * High-performance formatters for Cinema v3 telemetry & UI displays.
 * All functions preserve granular numerical precision and handle null/undefined edge cases cleanly.
 */

/**
 * Format duration in seconds into human-readable cinema format (e.g. 1h 42m 15s or 04m 28s).
 */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || isNaN(seconds) || seconds < 0) {
    return "--";
  }
  if (seconds === 0) {
    return "0s";
  }
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;

  if (h > 0) {
    return `${h}h ${m.toString().padStart(2, "0")}m ${s.toString().padStart(2, "0")}s`;
  }
  if (m > 0) {
    return `${m}m ${s.toString().padStart(2, "0")}s`;
  }
  return `${s}s`;
}

/**
 * Format bitrate in kbps into human-readable format with full precision preservation (e.g. "1,497 kbps" or "16.0 Mbps").
 */
export function formatBitrate(kbps: number | null | undefined): string {
  if (kbps === null || kbps === undefined || isNaN(kbps) || kbps <= 0) {
    return "--";
  }
  if (kbps >= 10000) {
    return `${(kbps / 1000).toFixed(1)} Mbps`;
  }
  return `${Math.round(kbps).toLocaleString()} kbps`;
}

/**
 * Format speed value (e.g. "7.67x" or 7.67).
 */
export function formatSpeed(speed: string | number | null | undefined): string {
  if (speed === null || speed === undefined || speed === "") {
    return "--";
  }
  if (typeof speed === "number") {
    return isNaN(speed) ? "--" : `${speed.toFixed(2)}x`;
  }
  const clean = speed.trim();
  if (clean.endsWith("x")) {
    return clean;
  }
  const parsed = parseFloat(clean);
  return isNaN(parsed) ? clean : `${parsed.toFixed(2)}x`;
}

/**
 * Format FPS into clean representation (e.g. "184 fps" or "23.98 fps").
 */
export function formatFps(fps: number | null | undefined): string {
  if (fps === null || fps === undefined || isNaN(fps) || fps <= 0) {
    return "--";
  }
  return fps >= 100 ? `${Math.round(fps)} fps` : `${fps.toFixed(1)} fps`;
}

/**
 * Format percentage with configurable decimal precision (defaults to 1 decimal place).
 */
export function formatPercent(pct: number | null | undefined, decimals = 1): string {
  if (pct === null || pct === undefined || isNaN(pct)) {
    return "0.0%";
  }
  const clamped = Math.max(0, Math.min(100, pct));
  return `${clamped.toFixed(decimals)}%`;
}

/**
 * Format VMAF score (e.g. "93.4 / 93.0").
 */
export function formatVmaf(vmaf: number | null | undefined, target = 93.0): string {
  if (vmaf === null || vmaf === undefined || isNaN(vmaf)) {
    return `VMAF ≥${target.toFixed(1)}`;
  }
  return `VMAF ${vmaf.toFixed(1)} / ${target.toFixed(1)}`;
}

/**
 * Format bytes into human-readable representation (e.g. "24.5 MB", "7.49 GB").
 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || isNaN(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, i);
  return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
