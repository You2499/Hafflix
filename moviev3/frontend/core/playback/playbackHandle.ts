import type { QualityLevel } from "@/components/player/QualityMenu";

export type PlaybackEngineKind = "hls.js" | "native";

export type PlaybackSnapshot = {
  engine: PlaybackEngineKind;
  engineLabel: string;
  family: string | null;
  autoEnabled: boolean;
  currentLevel: number;
  nextAutoLevel: number;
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
};

export type PlaybackHandle = {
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
