/**
 * High-performance formatters for Cinema v3 telemetry & UI displays.
 * All functions preserve granular numerical precision and handle null/undefined edge cases cleanly.
 */

/**
 * Canonical rendition tiers, keyed off WIDTH (the planner's invariant).
 * Heights drift on non-16:9 sources (956, 1276, 1040…), so height-keyed
 * labels lie — 1276 is not 1440p-tall, but it is 1440p-class. Mirrors
 * backend/app/encode/labels.py exactly; change both together.
 */
export type RenditionTierKey = "t480" | "t720" | "t1080" | "t1440" | "t2160";

const RENDITION_TIERS: Array<{ key: RenditionTierKey; name: string; short: string; minWidth: number }> = [
  { key: "t480", name: "480p SD", short: "480p", minWidth: 0 },
  { key: "t720", name: "720p HD", short: "720p", minWidth: 961 },
  { key: "t1080", name: "1080p FHD", short: "1080p", minWidth: 1601 },
  { key: "t1440", name: "1440p QHD", short: "1440p", minWidth: 2241 },
  { key: "t2160", name: "2160p 4K", short: "2160p", minWidth: 3201 },
];

export interface RenditionLabel {
  tierKey: RenditionTierKey;
  tierName: string;
  tierShort: string;
  codecLabel: string;
  hdrLabel: string;
  /** e.g. "1440p QHD · HEVC (2560x1276)" — tier for scanning, true raster in parens. */
  display: string;
}

/** Single owner of user-facing rendition names. True raster always shown; never snapped. */
export function formatRenditionLabel(
  width: number | null | undefined,
  height: number | null | undefined,
  codec?: string | null,
  hdr?: string | null
): RenditionLabel {
  const w = typeof width === "number" && Number.isFinite(width) && width > 0 ? Math.round(width) : 0;
  const h = typeof height === "number" && Number.isFinite(height) && height > 0 ? Math.round(height) : 0;
  let tier = RENDITION_TIERS[0];
  if (w > 0) {
    for (const candidate of RENDITION_TIERS) {
      if (w >= candidate.minWidth) tier = candidate;
    }
  } else if (h > 0) {
    if (h >= 1800) tier = RENDITION_TIERS.find((t) => t.key === "t2160") ?? tier;
    else if (h >= 1200) tier = RENDITION_TIERS.find((t) => t.key === "t1440") ?? tier;
    else if (h >= 850) tier = RENDITION_TIERS.find((t) => t.key === "t1080") ?? tier;
    else if (h >= 600) tier = RENDITION_TIERS.find((t) => t.key === "t720") ?? tier;
    else tier = RENDITION_TIERS[0];
  }
  // Codec slugs arrive raw ("h264", "hevc", "av1") from most callers, but
  // the ladder monitor passes full display strings ("1080p FHD · H.264
  // (1920x800)") — so match dotted forms too. "H.264" has a dot between H
  // and 264, which a bare /h264/ never matches (that exact miss rendered
  // "1080p FHD · 1080P FHD · H.264 (1920X800) (1920x800)").
  const codecLabel = /av01|av1/i.test(codec ?? "") ? "AV1" : /hevc|h\.?265/i.test(codec ?? "") ? "HEVC" : /avc|h\.?264/i.test(codec ?? "") ? "H.264" : (codec ?? "").toUpperCase() || "—";
  const hdrUpper = (hdr ?? "").toUpperCase();
  const hdrLabel =
    hdrUpper === "DOLBY_VISION" ? "Dolby Vision"
    : hdrUpper === "HDR10" ? "HDR10"
    : hdrUpper === "HLG" ? "HLG"
    : hdrUpper === "HDR" ? "HDR"
    : "SDR";
  return {
    tierKey: tier.key,
    tierName: tier.name,
    tierShort: tier.short,
    codecLabel,
    hdrLabel,
    display: `${tier.name} · ${codecLabel} (${w}x${h})`,
  };
}

/** Split a family slug ("av1-hdr10") into codec + HDR tokens for labels. */
export function familyCodecHdr(family: string | null | undefined): { codec: string; hdr: string } {
  const f = (family ?? "").toLowerCase();
  if (f.startsWith("dolby-vision")) return { codec: "hevc", hdr: "Dolby Vision" };
  if (f === "av1-hdr10") return { codec: "av1", hdr: "HDR10" };
  if (f === "av1-sdr") return { codec: "av1", hdr: "SDR" };
  if (f === "hevc-hdr10") return { codec: "hevc", hdr: "HDR10" };
  if (f === "hevc-hlg") return { codec: "hevc", hdr: "HLG" };
  if (f === "hevc-sdr") return { codec: "hevc", hdr: "SDR" };
  return { codec: "h264", hdr: "SDR" };
}

/** Decimal GB/hour from a bitrate — the data-cost number (matches backend docs). */
export function formatDataPerHour(bps: number | null | undefined): string {
  if (bps == null || !Number.isFinite(bps) || bps <= 0) return "—";
  return `~${((bps * 450) / 1e9).toFixed(1)} GB/hr`;
}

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
