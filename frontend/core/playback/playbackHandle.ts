import type { QualityLevel } from "@/components/player/QualityMenu";
import type { BrowserCapability, MediaFamily } from "@/types/v3";

export type PlaybackEngineKind = "hls.js" | "native";

export type PlaybackSnapshot = {
  engine: PlaybackEngineKind;
  engineLabel: string;
  playerVersion: string | null;
  gitSha: string | null;
  family: string | null;
  autoEnabled: boolean;
  requestedLevel?: number | null;
  currentLevel: number;
  nextAutoLevel: number;
  nextLoadLevel?: number | null;
  loadLevel: number;
  levels: QualityLevel[];
  currentBitrate: number | null;
  playlistBitrate: number | null;
  fragmentBitrate: number | null;
  measuredBandwidth: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  audioTrack: string | null;
  frameRate: number | null;
  width: number | null;
  height: number | null;
  videoRange: string | null;
  supplementalCodecs: string | null;
  variantUri: string | null;
  droppedFrames: number | null;
  decodedFrames: number | null;
  // ABR truth (hls.js only; null on native). Surfaced in Stats for Nerds
  // so panel Throughput (TTFB-excluded goodput) is never confused with
  // the EWMA estimate ABR actually uses.
  bandwidthEstimate: number | null;
  decisionReason?: string;
  ttfbEstimate: number | null;
  autoLevelCapping: number | null;
  maxAutoLevel: number | null;
  lastFragAgeMs: number | null;
  fpsDropNoted: boolean | null;
  throughputJitter?: number | null;
  dynamicHeadroom?: number | null;
  segmentDuration?: number | null;
};

export type PlaybackHandle = {
  supportsManualQuality?: boolean;
  engine: PlaybackEngineKind;
  engineLabel: string;
  setQualityLevel: (index: number) => void;
  getQualityLevel: () => number;
  getLevels: () => QualityLevel[];
  getSnapshot: () => PlaybackSnapshot;
  destroy: () => void;
};

const HANDLE_KEY = "_playbackHandle";

export function setPlaybackHandle(
  video: HTMLVideoElement,
  handle: PlaybackHandle,
): void {
  (video as unknown as { [HANDLE_KEY]?: PlaybackHandle })[HANDLE_KEY] = handle;
}

export function getPlaybackHandle(
  video: HTMLVideoElement | null,
): PlaybackHandle | null {
  if (!video) return null;
  return (video as unknown as { [HANDLE_KEY]?: PlaybackHandle })[HANDLE_KEY] ?? null;
}

export function clearPlaybackHandle(video: HTMLVideoElement): void {
  delete (video as unknown as { [HANDLE_KEY]?: PlaybackHandle })[HANDLE_KEY];
}

export interface CapabilityReport {
  capability: BrowserCapability;
  family: MediaFamily | null;
  available: MediaFamily[];
  startIndex: number | null;
  demoted: MediaFamily[];
}

const REPORT_KEY = "_capabilityReport";

export function setCapabilityReport(
  video: HTMLVideoElement,
  report: CapabilityReport,
): void {
  (video as unknown as { [REPORT_KEY]?: CapabilityReport })[REPORT_KEY] = report;
}

export function getCapabilityReport(
  video: HTMLVideoElement | null,
): CapabilityReport | null {
  if (!video) return null;
  return (video as unknown as { [REPORT_KEY]?: CapabilityReport })[REPORT_KEY] ?? null;
}

export function updateCapabilityReport(
  video: HTMLVideoElement | null,
  patch: Partial<CapabilityReport>,
): void {
  if (!video) return;
  const current = getCapabilityReport(video);
  if (!current) return;
  setCapabilityReport(video, { ...current, ...patch });
}

/** Recommended start rung from the manifest probe (attach-time only). */
export function setStartIndex(video: HTMLVideoElement | null, startIndex: number): void {
  if (!video) return;
  updateCapabilityReport(video, { startIndex });
}
