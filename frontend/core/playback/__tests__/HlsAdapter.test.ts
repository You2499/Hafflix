import { beforeEach, describe, expect, it, vi } from "vitest";

import type { BrowserCapability } from "../../../types/v3";

const { hlsInstance, HlsMock } = vi.hoisted(() => {
  const instance = {
    attachMedia: vi.fn(),
    destroy: vi.fn(),
    loadSource: vi.fn(),
    on: vi.fn(),
    startLoad: vi.fn(),
    recoverMediaError: vi.fn(),
    levels: [
      { videoCodec: "avc1.640028", height: 480, width: 854, bitrate: 800000 },
      { videoCodec: "hvc1.2.4.L153.B0", height: 2160, width: 3840, bitrate: 16000000 },
    ],
    audioTracks: [],
    audioTrack: 0,
    startLevel: -1,
    nextLevel: -1,
    nextAutoLevel: -1,
    currentLevel: -1,
    loadLevel: -1,
    autoLevelEnabled: true,
    bandwidthEstimate: 40_000_000,
  };
  const constructor = Object.assign(vi.fn(() => instance), {
    isSupported: vi.fn(() => true),
    Events: {
      MEDIA_ATTACHED: "hlsMediaAttached",
      MANIFEST_LOADED: "hlsManifestLoaded",
      AUDIO_TRACKS_UPDATED: "hlsAudioTracksUpdated",
      MANIFEST_PARSED: "hlsManifestParsed",
      LEVEL_SWITCHED: "hlsLevelSwitched",
      FRAG_BUFFERED: "hlsFragBuffered",
      ERROR: "hlsError",
    },
    ErrorTypes: {
      NETWORK_ERROR: "networkError",
      MEDIA_ERROR: "mediaError",
    },
  });
  return { hlsInstance: instance, HlsMock: constructor };
});

vi.mock("hls.js", () => ({ default: HlsMock }));

import { attachHls } from "../HlsAdapter";
import { getPlaybackHandle } from "../playbackHandle";

const capability: BrowserCapability = {
  nativeHls: true,
  mse: true,
  h264: true,
  hevc: true,
  hdr: true,
  dolbyVisionP5: false,
  dolbyVisionP8: false,
  maxWidth: 3840,
  maxHeight: 2160,
  modeLabel: "Native HLS (Apple EDR)",
};

const video = {
  pause: vi.fn(),
  load: vi.fn(),
  play: vi.fn(),
  removeAttribute: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  dispatchEvent: vi.fn(),
  videoWidth: 3840,
  videoHeight: 2080,
  currentTime: 0,
  paused: true,
} as unknown as HTMLVideoElement;

describe("attachHls", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    HlsMock.isSupported.mockReturnValue(true);
    HlsMock.mockImplementation(() => hlsInstance);
    hlsInstance.startLevel = -1;
    hlsInstance.nextAutoLevel = -1;
    hlsInstance.currentLevel = 4;
    hlsInstance.autoLevelEnabled = true;
  });

  it("uses hls.js even when the browser advertises native HLS", async () => {
    await attachHls(video, "/master.m3u8", capability, "h264-sdr");
    expect(HlsMock).toHaveBeenCalled();
    expect(hlsInstance.attachMedia).toHaveBeenCalledWith(video);
  });

  it("keeps ABR in auto after the master is parsed instead of pinning the lowest rung", async () => {
    await attachHls(video, "/master.m3u8", capability, "hevc-sdr");

    const manifestHandler = hlsInstance.on.mock.calls.find(
      ([event]) => event === HlsMock.Events.MANIFEST_PARSED,
    )?.[1] as (() => void) | undefined;
    expect(manifestHandler).toBeDefined();
    manifestHandler?.();

    expect(hlsInstance.startLevel).toBe(-1);
    expect(hlsInstance.nextAutoLevel).toBe(-1);
    expect(hlsInstance.currentLevel).toBe(-1);
  });

  it("exposes a quality controller that can lock and unlock rungs", async () => {
    await attachHls(video, "/master.m3u8", capability, "h264-sdr");
    const handle = getPlaybackHandle(video);
    expect(handle).toBeTruthy();
    handle?.setQualityLevel(1);
    // Next-fragment switch only: locking must NOT touch currentLevel (that
    // fires immediateLevelSwitch + full-buffer flush and stalls refetch).
    expect(hlsInstance.nextLevel).toBe(1);
    expect(hlsInstance.currentLevel).not.toBe(1);
    handle?.setQualityLevel(-1);
    expect(hlsInstance.currentLevel).toBe(-1);
  });

  it("falls back to native HLS when hls.js is unavailable", async () => {
    HlsMock.isSupported.mockReturnValue(false);
    const nativeVideo = {
      ...video,
      src: "",
      paused: true,
    } as unknown as HTMLVideoElement;
    await attachHls(nativeVideo, "/master.m3u8", capability, "h264-sdr");
    expect(HlsMock).not.toHaveBeenCalled();
    expect(nativeVideo.src).toBe("/master.m3u8");
  });
});
