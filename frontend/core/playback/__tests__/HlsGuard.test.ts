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
    nextLoadLevel: -1,
    config: { minAutoBitrate: 0 },
    trigger: vi.fn(),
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
      instance.nextLoadLevel = -1;
      instance.config.minAutoBitrate = 0;
      instance.trigger.mockClear();
      instance.nextLoadLevel = -1;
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

  it("overrules a foreign downgrade while the buffer is healthy", async () => {
    vi.useFakeTimers();
    try {
      const video = makeVideo();
      // Saturated buffer: 40s ahead. Nothing about the tank justifies
      // stepping down, no matter who ordered it.
      (video as unknown as { buffered: unknown }).buffered = {
        length: 1,
        start: () => 0,
        end: () => 40,
      };
      await attachHls(video, "/master.m3u8", capability, "h264-sdr");
      listeners.get(HlsMock.Events.MANIFEST_PARSED)?.();
      listeners.get(HlsMock.Events.LEVEL_SWITCHING)?.(null, { level: 2 });
      listeners.get(HlsMock.Events.LEVEL_SWITCHED)?.(null, { level: 2 });

      // hls.js's own estimator orders 2 -> 1 on stale memory. The Battery
      // sees 40s of cushion: no downgrade fires, and the door must not touch
      // the pending upgrade pin sitting in nextLoadLevel either.
      hlsInstance.nextLoadLevel = 4;
      listeners.get(HlsMock.Events.LEVEL_SWITCHING)?.(null, { level: 1 });
      expect(hlsInstance.nextLoadLevel).toBe(4);
      expect(hlsInstance.nextLevel).toBe(-1);
      expect(hlsInstance.autoLevelEnabled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds a premature upgrade via nextLoadLevel with no caps and no manual mode", async () => {
    vi.useFakeTimers();
    try {
      const video = makeVideo();
      // 12s ahead on a 6s grid: dead zone (no downgrade, no climb) — the
      // only correct answer here is "hold at 2".
      (video as unknown as { buffered: unknown }).buffered = {
        length: 1,
        start: () => 0,
        end: () => 12,
      };
      await attachHls(video, "/master.m3u8", capability, "h264-sdr");

      listeners.get(HlsMock.Events.MANIFEST_PARSED)?.();
      expect(hlsInstance.autoLevelEnabled).toBe(true);

      // Settle on rung 3 (index 2).
      listeners.get(HlsMock.Events.LEVEL_SWITCHING)?.(null, { level: 2 });
      listeners.get(HlsMock.Events.LEVEL_SWITCHED)?.(null, { level: 2 });

      // A 2 -> 3 attempt with a dead-zone buffer must be left alone: the
      // door writes nothing on opposed moves, so a pending upgrade pin from
      // an earlier fire survives. Simulate one sitting in nextLoadLevel.
      hlsInstance.bandwidthEstimate = 1_000_000;
      hlsInstance.nextLoadLevel = 4;
      listeners.get(HlsMock.Events.LEVEL_SWITCHING)?.(null, { level: 3 });

      // Untouched pin, no cap, still fully auto.
      expect(hlsInstance.nextLoadLevel).toBe(4);
      expect(hlsInstance.autoLevelCapping).toBe(-1);
      expect(hlsInstance.nextLevel).toBe(-1);
      expect(hlsInstance.autoLevelEnabled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("steps down via nextLoadLevel so urgent downgrades preserve auto mode", async () => {
    const video = makeVideo();
    // 4s of forward buffer: below one 6s segment (downgrade) but above the
    // 3s emergency line (single step, not double).
    (video as unknown as { buffered: unknown }).buffered = {
      length: 1,
      start: () => 0,
      end: () => 4,
    };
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

    expect(hlsInstance.nextLoadLevel).toBe(2);
    expect(hlsInstance.nextLevel).toBe(-1);
    expect(hlsInstance.autoLevelEnabled).toBe(true);
  });

  it("ratchets minAutoLevel on downgrades and real switches, releases on manual", async () => {
    const video = makeVideo();
    (video as unknown as { buffered: unknown }).buffered = {
      length: 1,
      start: () => 0,
      end: () => 4,
    };
    await attachHls(video, "/master.m3u8", capability, "h264-sdr");
    listeners.get(HlsMock.Events.MANIFEST_PARSED)?.();

    // Thin buffer on rung 4: battery downgrades and floors the ratchet.
    hlsInstance.loadLevel = 3;
    listeners
      .get(HlsMock.Events.FRAG_BUFFERED)?.(null, {
        frag: { duration: 6 },
        stats: { total: 8000 },
      });
    expect(hlsInstance.nextLoadLevel).toBe(2);
    expect(hlsInstance.config.minAutoBitrate).toBe(6_000_000);

    // Real switches re-ratchet to reality.
    listeners.get(HlsMock.Events.LEVEL_SWITCHED)?.(null, { level: 2 });
    expect(hlsInstance.config.minAutoBitrate).toBe(6_000_000);

    // Manual control (either direction) drops the ratchet entirely so a
    // human pick below the floor is never vetoed.
    const { getPlaybackHandle } = await import("../playbackHandle");
    const handle = getPlaybackHandle(video);
    handle?.setQualityLevel(0);
    expect(hlsInstance.config.minAutoBitrate).toBe(0);
    handle?.setQualityLevel(-1);
    expect(hlsInstance.config.minAutoBitrate).toBe(0);
    expect(hlsInstance.autoLevelEnabled).toBe(true);
  });

  it("holds the rung while seeking instead of panic-downgrading an empty tank", async () => {
    const video = makeVideo();
    (video as unknown as { seeking: boolean }).seeking = true;
    await attachHls(video, "/master.m3u8", capability, "h264-sdr");
    listeners.get(HlsMock.Events.MANIFEST_PARSED)?.();

    // Mid-rung with a post-seek empty buffer: the grace window writes
    // nothing (hands off — pinning here is what used to wipe pending
    // upgrades). nextLoadLevel stays exactly as it was.
    hlsInstance.loadLevel = 3;
    listeners
      .get(HlsMock.Events.FRAG_BUFFERED)?.(null, {
        frag: { duration: 6 },
        stats: { total: 8000 },
      });

    expect(hlsInstance.nextLoadLevel).toBe(-1);
    expect(hlsInstance.autoLevelEnabled).toBe(true);
  });

  it("rings the 401 auth bell exactly once instead of per fetch layer", async () => {
    const video = makeVideo();
    const dispatched: string[] = [];
    (video as unknown as { dispatchEvent: (e: Event) => void }).dispatchEvent = ((
      e: Event,
    ) => {
      dispatched.push(e.type);
    }) as typeof video.dispatchEvent;
    const windowDispatched: string[] = [];
    vi.stubGlobal("window", {
      dispatchEvent: (e: Event) => {
        windowDispatched.push(e.type);
      },
    });
    vi.stubGlobal("fetch", () =>
      Promise.resolve({ status: 401, ok: false } as Response),
    );
    try {
      await expect(
        attachHls(video, "/media/aid/master.m3u8", capability, "h264-sdr"),
      ).rejects.toThrow("401");
      expect(
        dispatched.filter((t) => t === "playback-auth-expired"),
      ).toHaveLength(1);
      expect(
        windowDispatched.filter((t) => t === "hafflix-auth-expired"),
      ).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("flushes once per genuine rung change and never below the cushion floor", async () => {
    vi.useFakeTimers();
    try {
      const video = makeVideo();
      // Fat buffer: 40s ahead on a 6s grid — above the 3.5-segment climb bar.
      (video as unknown as { buffered: unknown }).buffered = {
        length: 1,
        start: () => 0,
        end: () => 40,
      };
      await attachHls(video, "/master.m3u8", capability, "h264-sdr");
      listeners.get(HlsMock.Events.MANIFEST_PARSED)?.();

      // Playing rung 2 (index 1) of 5: first upgrade to rung 3 flushes once,
      // starting at or beyond the ~20s cushion floor (currentTime 0).
      hlsInstance.loadLevel = 1;
      const fragEvent = { frag: { duration: 6 }, stats: { total: 8000 } };
      listeners.get(HlsMock.Events.FRAG_BUFFERED)?.(null, fragEvent);
      expect(hlsInstance.nextLoadLevel).toBe(2);
      expect(hlsInstance.trigger).toHaveBeenCalledTimes(1);
      const flushArgs = (hlsInstance.trigger as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][1] as {
        startOffset: number;
      };
      expect(flushArgs.startOffset).toBeGreaterThanOrEqual(20);

      // Dwell passes, switch still pending (load level lags): same target
      // again — rung moves, nothing dumps (memory, not dwell, blocks it).
      await vi.advanceTimersByTimeAsync(2500);
      listeners.get(HlsMock.Events.FRAG_BUFFERED)?.(null, fragEvent);
      expect(hlsInstance.nextLoadLevel).toBe(2);
      expect(hlsInstance.trigger).toHaveBeenCalledTimes(1);

      // Genuine new rung (switch completed, climbing again): dumps once more.
      hlsInstance.loadLevel = 2;
      await vi.advanceTimersByTimeAsync(2500);
      listeners.get(HlsMock.Events.FRAG_BUFFERED)?.(null, fragEvent);
      expect(hlsInstance.nextLoadLevel).toBe(3);
      expect(hlsInstance.trigger).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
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
