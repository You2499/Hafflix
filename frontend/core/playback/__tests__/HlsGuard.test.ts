import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BrowserCapability } from "../../../types/v3";

// Mock hls.js that emulates the real manual-mode contract (verified against
// hls.js 1.7.3 source): assigning a fixed index to nextLevel/currentLevel
// engages manual mode (autoLevelEnabled === false); only -1 releases it.
// nextAutoLevel is the one-fragment forced-auto API and never touches mode.
const { hlsInstance, HlsMock, listeners } = vi.hoisted(() => {
  const listeners = new Map<string, (...args: unknown[]) => void>();
  let manual = -1;
  const instance = {
    levels: [
      { videoCodec: "avc1.640028", height: 480, width: 854, bitrate: 800_000 },
      { videoCodec: "avc1.640028", height: 720, width: 1280, bitrate: 2_500_000 },
      { videoCodec: "avc1.640028", height: 1080, width: 1920, bitrate: 6_000_000 },
      { videoCodec: "avc1.640028", height: 1440, width: 2560, bitrate: 12_000_000 },
      { videoCodec: "avc1.640028", height: 2160, width: 3840, bitrate: 20_000_000 },
    ],
    audioTracks: [],
    audioTrack: 0,
    startLevel: -1,
    loadLevel: -1,
    autoLevelCapping: -1,
    bandwidthEstimate: 40_000_000,
    attachMedia: vi.fn(),
    destroy: vi.fn(),
    loadSource: vi.fn(),
    startLoad: vi.fn(),
    recoverMediaError: vi.fn(),
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      listeners.set(event, cb);
    }),
    get autoLevelEnabled() {
      return manual === -1;
    },
    _currentLevel: -1,
    get currentLevel() {
      return this._currentLevel;
    },
    set currentLevel(v: number) {
      manual = v;
      this._currentLevel = v;
    },
    _nextLevel: -1,
    get nextLevel() {
      return this._nextLevel;
    },
    set nextLevel(v: number) {
      manual = v;
      this._nextLevel = v;
    },
    _nextAutoLevel: -1,
    get nextAutoLevel() {
      return this._nextAutoLevel;
    },
    set nextAutoLevel(v: number) {
      this._nextAutoLevel = v;
    },
    __resetAuto() {
      manual = -1;
      instance._currentLevel = -1;
      instance._nextLevel = -1;
      instance._nextAutoLevel = -1;
      instance.autoLevelCapping = -1;
      instance.startLevel = -1;
      instance.loadLevel = -1;
      instance.bandwidthEstimate = 40_000_000;
      listeners.clear();
    },
  };
  const constructor = Object.assign(vi.fn(() => instance), {
    isSupported: vi.fn(() => true),
    Events: {
      MEDIA_ATTACHED: "hlsMediaAttached",
      MANIFEST_LOADED: "hlsManifestLoaded",
      AUDIO_TRACKS_UPDATED: "hlsAudioTracksUpdated",
      MANIFEST_PARSED: "hlsManifestParsed",
      LEVEL_SWITCHING: "hlsLevelSwitching",
      LEVEL_SWITCHED: "hlsLevelSwitched",
      FRAG_BUFFERED: "hlsFragBuffered",
      ERROR: "hlsError",
    },
    ErrorTypes: {
      NETWORK_ERROR: "networkError",
      MEDIA_ERROR: "mediaError",
    },
  });
  return { hlsInstance: instance, HlsMock: constructor, listeners };
});

vi.mock("hls.js", () => ({ default: HlsMock }));

import { attachHls, isIosDevice } from "../HlsAdapter";

const capability: BrowserCapability = {
  nativeHls: false,
  mse: true,
  h264: true,
  hevc: false,
  hdr: false,
  dolbyVisionP5: false,
  dolbyVisionP8: false,
  maxWidth: 1920,
  maxHeight: 1080,
  modeLabel: "MSE / hls.js",
};

function makeVideo() {
  return {
    pause: vi.fn(),
    load: vi.fn(),
    play: vi.fn(),
    removeAttribute: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
    videoWidth: 0,
    videoHeight: 0,
    currentTime: 0,
    paused: true,
    buffered: { length: 0 },
  } as unknown as HTMLVideoElement;
}

describe("ABR upgrade guard", () => {
  beforeEach(() => {
    vi.useRealTimers();
    hlsInstance.__resetAuto();
    HlsMock.mockImplementation(() => hlsInstance);
  });

  it("holds a blocked upgrade with the cap only and never engages manual mode", async () => {
    vi.useFakeTimers();
    try {
      const video = makeVideo();
      await attachHls(video, "/master.m3u8", capability, "h264-sdr");

      listeners.get(HlsMock.Events.MANIFEST_PARSED)?.();
      expect(hlsInstance.autoLevelEnabled).toBe(true);

      // Settle on rung 3 (index 2).
      listeners.get(HlsMock.Events.LEVEL_SWITCHING)?.(null, { level: 2 });
      listeners.get(HlsMock.Events.LEVEL_SWITCHED)?.(null, { level: 2 });

      // Throughput collapses: the immediate 3 -> 4 attempt must be held.
      hlsInstance.bandwidthEstimate = 1_000_000;
      listeners.get(HlsMock.Events.LEVEL_SWITCHING)?.(null, { level: 3 });

      // Held by cap, still in auto — this is the regression assertion.
      // The old code assigned hls.nextLevel here, which flips manual mode
      // on permanently (Stats "Mode locked", never climbs again).
      expect(hlsInstance.autoLevelCapping).toBe(2);
      expect(hlsInstance.nextLevel).toBe(-1);
      expect(hlsInstance.autoLevelEnabled).toBe(true);

      // The cap releases unconditionally after the dwell, even though the
      // old code skipped the release once manual mode was engaged. -1 is
      // hls.js's uncapped sentinel (Infinity does not fully restore it).
      await vi.advanceTimersByTimeAsync(9000);
      expect(hlsInstance.autoLevelCapping).toBe(-1);
      expect(hlsInstance.autoLevelEnabled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("steps down via nextAutoLevel so urgent downgrades preserve auto mode", async () => {
    const video = makeVideo();
    await attachHls(video, "/master.m3u8", capability, "h264-sdr");
    listeners.get(HlsMock.Events.MANIFEST_PARSED)?.();

    // Playing rung 4 (index 3) via the load level (no manual semantics).
    hlsInstance.loadLevel = 3;
    hlsInstance.bandwidthEstimate = 1_000_000;
    listeners
      .get(HlsMock.Events.FRAG_BUFFERED)?.(null, {
        frag: { duration: 6 },
        stats: { total: 8000 },
      });

    expect(hlsInstance.nextAutoLevel).toBe(2);
    expect(hlsInstance.nextLevel).toBe(-1);
    expect(hlsInstance.autoLevelEnabled).toBe(true);
  });
});

describe("isIosDevice", () => {
  const UA_IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
  const UA_IPAD_DESKTOP =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
  const UA_MAC =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
  const UA_WINDOWS =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("routes iPhones, iPads, and touch-Macs masquerading as Macintosh to native HLS", () => {
    vi.stubGlobal("navigator", { userAgent: UA_IPHONE, maxTouchPoints: 5 });
    expect(isIosDevice()).toBe(true);
    vi.stubGlobal("navigator", { userAgent: UA_IPAD_DESKTOP, maxTouchPoints: 5 });
    expect(isIosDevice()).toBe(true);
    vi.stubGlobal("navigator", { userAgent: UA_MAC, maxTouchPoints: 0 });
    expect(isIosDevice()).toBe(false);
    vi.stubGlobal("navigator", { userAgent: UA_WINDOWS, maxTouchPoints: 0 });
    expect(isIosDevice()).toBe(false);
  });
});
