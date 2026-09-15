// frontend/types/quality.ts

export type QualityId = "auto" | "4k" | "2160p" | "1440p" | "1080p" | "720p" | "480p" | "360p";

export interface QualityOption {
  id: string;
  label: string;
  badge?: string;
  levelIndex: number; // -1 for Auto, 0..N for specific rendition
  width?: number;
  height?: number;
  bitrate?: number; // bits per second
  isAuto?: boolean;
}

export function formatBitrate(bps?: number): string {
  if (!bps || bps <= 0) return "";
  if (bps >= 1_000_000) {
    const mbps = (bps / 1_000_000).toFixed(1);
    return `${mbps} Mbps`;
  }
  const kbps = Math.round(bps / 1_000);
  return `${kbps} kbps`;
}

export function formatResolutionLabel(width?: number, height?: number): { label: string; badge: string } {
  if (!height || !width) {
    return { label: "Standard", badge: "" };
  }
  if (width >= 3840 || height >= 2160) {
    return { label: "4K UHD", badge: "Native" };
  }
  if (width >= 2560 || height >= 1440) {
    return { label: "1440p QHD", badge: "2K" };
  }
  if (width >= 1920 || height >= 1080) {
    return { label: "1080p", badge: "Full HD" };
  }
  if (width >= 1280 || height >= 720) {
    return { label: "720p", badge: "HD" };
  }
  if (width >= 854 || height >= 480) {
    return { label: "480p", badge: "SD" };
  }
  return { label: "360p", badge: "Mobile" };
}
