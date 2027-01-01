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
    get maxAutoLevel() { return this.levels.length - 1; },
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
  class MockAbr {
    private plan = 4;
    forcedAutoLevel = -1;
    get nextAutoLevel() { return this.plan; }
    set nextAutoLevel(value: number) { this.plan = value; }
  }
  const constructor = Object.assign(vi.fn<(_config: { abrController: typeof MockAbr }) => typeof instance>(() => instance), {
    DefaultConfig: { abrController: MockAbr },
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

  it("leaves an emergency estimate free to drop all the way to the lowest rung", async () => {
    const video = makeVideo();
    const cleanup = await attachHls(video, "/master.m3u8", capability, "h264-sdr");
    listeners.get(HlsMock.Events.MANIFEST_PARSED)?.();
    hlsInstance.loadLevel = 4;
    hlsInstance.nextAutoLevel = 0;
    hlsInstance.bandwidthEstimate = 300_000;
    listeners.get(HlsMock.Events.FRAG_BUFFERED)?.(null, { frag: { type: "main", duration: 6 } });
    expect(hlsInstance.nextLoadLevel).toBe(0);
    expect(hlsInstance.autoLevelEnabled).toBe(true);
    expect(hlsInstance.config.minAutoBitrate).toBe(0);
    cleanup();
  });

  it("prevents an autonomous promotion during a hold and preserves deeper emergency drops", async () => {
    const video = makeVideo();
    let seconds = 12;
    Object.defineProperty(video, "buffered", {
      value: { length: 1, start: () => 0, end: () => seconds },
    });
    const cleanup = await attachHls(video, "/master.m3u8", capability, "h264-sdr");
    try {
      const Controller = HlsMock.mock.calls.at(-1)![0].abrController;
      const abr = new Controller();
      const receive = () => listeners.get(HlsMock.Events.FRAG_BUFFERED)?.(null, {
        frag: { type: "main", duration: 6 },
      });
      hlsInstance.loadLevel = 2;
      expect(abr.nextAutoLevel).toBe(4);
      receive();
      expect(abr.nextAutoLevel).toBe(2);
      abr.nextAutoLevel = 0;
      expect(abr.nextAutoLevel).toBe(0);
      abr.nextAutoLevel = 4;
      seconds = 25;
      receive();
      expect(abr.nextAutoLevel).toBe(3);
      expect(hlsInstance.autoLevelEnabled).toBe(true);
    } finally { cleanup(); }
  });

  it("holds the current level between the battery thresholds", async () => {
    const video = makeVideo();
    Object.defineProperty(video, "buffered", {
      value: { length: 1, start: () => 0, end: () => 12 },
    });
    const cleanup = await attachHls(video, "/master.m3u8", capability, "h264-sdr");
    listeners.get(HlsMock.Events.MANIFEST_PARSED)?.();
    hlsInstance.loadLevel = 2;
    listeners.get(HlsMock.Events.FRAG_BUFFERED)?.(null, { frag: { type: "main", duration: 6 } });
    expect(hlsInstance.nextLoadLevel).toBe(-1);
    expect(hlsInstance.autoLevelEnabled).toBe(true);
    cleanup();
  });

  it("recovers full quality after temporary decoder pressure without a persistent cap", async () => {
    vi.useFakeTimers();
    const video = makeVideo();
    let frames = 100;
    let dropped = 0;
    Object.defineProperties(video, {
      paused: { value: false },
      buffered: { value: { length: 1, start: () => 0, end: () => 30 } },
      getVideoPlaybackQuality: { value: () => ({ totalVideoFrames: frames, droppedVideoFrames: dropped }) },
    });
    const cleanup = await attachHls(video, "/master.m3u8", capability, "h264-sdr");
    try {
      listeners.get(HlsMock.Events.MANIFEST_PARSED)?.();
      hlsInstance.loadLevel = 4;
      listeners.get(HlsMock.Events.FRAG_BUFFERED)?.(null, { frag: { type: "main", duration: 6 } });
      const sample = (loss: number) => {
        frames += 50;
        dropped += loss;
        vi.advanceTimersByTime(2000);
      };
      sample(0);
      sample(12);
      expect(hlsInstance.nextLoadLevel).toBe(-1);
      sample(12);
      expect(hlsInstance.nextLoadLevel).toBe(3);
      hlsInstance.loadLevel = 3;
      sample(0);
      expect(hlsInstance.nextLoadLevel).toBe(4);
      expect(hlsInstance.autoLevelCapping).toBe(-1);
    } finally {
      cleanup();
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

  it("leaves the lowest rung available after downgrades, switches and manual selection", async () => {
    const video = makeVideo();
    (video as unknown as { buffered: unknown }).buffered = {
      length: 1,
      start: () => 0,
      end: () => 4,
    };
    await attachHls(video, "/master.m3u8", capability, "h264-sdr");
    listeners.get(HlsMock.Events.MANIFEST_PARSED)?.();

    hlsInstance.bandwidthEstimate = 1_000_000;
    hlsInstance.loadLevel = 3;
    listeners
      .get(HlsMock.Events.FRAG_BUFFERED)?.(null, {
        frag: { duration: 6 },
        stats: { total: 8000 },
      });
    expect(hlsInstance.nextLoadLevel).toBe(2);
    expect(hlsInstance.config.minAutoBitrate).toBe(0);

    listeners.get(HlsMock.Events.LEVEL_SWITCHED)?.(null, { level: 2 });
    expect(hlsInstance.config.minAutoBitrate).toBe(0);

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

  it.each([["hevc-sdr", 4], ["h264-sdr", 2]] as const)(
    "uses the full %s ladder on a small screen after two fast main segments", async (family, count) => {
      const video = makeVideo();
      let buffered = 6;
      Object.defineProperties(video, {
        clientWidth: { value: 320 }, clientHeight: { value: 180 },
        buffered: { value: { length: 1, start: () => 0, end: () => buffered } },
      });
      const original = hlsInstance.levels;
      hlsInstance.levels = original.slice(1, 1 + count).map(level => ({
        ...level, videoCodec: count === 4 ? "hvc1.1.6.L153.B0" : level.videoCodec,
      }));
      const cleanup = await attachHls(video, "/master.m3u8", { ...capability, hevc: true }, family);
      try {
        listeners.get(HlsMock.Events.MANIFEST_PARSED)?.();
        hlsInstance.loadLevel = 0;
        const load = (sn: number) => listeners.get(HlsMock.Events.FRAG_BUFFERED)?.(null, {
          frag: { type: "main", sn, duration: 6 },
          stats: { total: 2_000_000, loading: { start: 100, end: 400 } },
        });
        load(1);
        expect(hlsInstance.nextLoadLevel).toBe(-1);
        buffered = 11;
        load(2);
        expect(hlsInstance.nextLoadLevel).toBe(count - 1);
        expect(hlsInstance.autoLevelEnabled).toBe(true);
        expect(hlsInstance.trigger).not.toHaveBeenCalled();
      } finally {
        cleanup();
        hlsInstance.levels = original;
      }
    },
  );

  it("only promotes sustainable video loads and keeps the buffered data", async () => {
    const video = makeVideo();
    Object.defineProperty(video, "buffered", {
      value: { length: 1, start: () => 0, end: () => 40 },
    });
    await attachHls(video, "/master.m3u8", capability, "h264-sdr");
    listeners.get(HlsMock.Events.MANIFEST_PARSED)?.();
    hlsInstance.loadLevel = 1;
    const buffered = (type: string, sn: number | string) =>
      listeners.get(HlsMock.Events.FRAG_BUFFERED)?.(null, {
        frag: { type, duration: 6, sn }, stats: { total: 8000 },
      });
    buffered("audio", 3);
    buffered("main", "initSegment");
    expect(hlsInstance.nextLoadLevel).toBe(-1);
    hlsInstance.bandwidthEstimate = 2_000_000;
    buffered("main", 3);
    expect(hlsInstance.nextLoadLevel).toBe(-1);
    hlsInstance.bandwidthEstimate = 15_000_000;
    buffered("main", 4);
    expect(hlsInstance.nextLoadLevel).toBe(2);
    expect(hlsInstance.trigger).not.toHaveBeenCalled();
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

it("uses real segment budgets on small screens and releases them for emergency, seek and manual mode", async () => {
  hlsInstance.__resetAuto();
  HlsMock.mockImplementation(() => hlsInstance);
  const video = makeVideo();
  const events = new Map<string, () => void>();
  Object.defineProperties(video, {
    clientWidth: { value: 320 }, currentTime: { value: 2996 },
    buffered: { value: { length: 1, start: () => 2996, end: () => 3014 } },
    addEventListener: { value: (key: string, fn: () => void) => events.set(key, fn) },
  });
  const orig = hlsInstance.levels;
  hlsInstance.levels = orig.slice(1).map(level => ({ ...level, videoCodec: "hvc1.2.4.L153.B0" }));
  hlsInstance.bandwidthEstimate = 12_000_000;
  const pairs = Array.from({ length: 550 }, (_, i) => [(i + 1) * 6000, 3000]).flat();
  const master = "#EXTM3U\n" + hlsInstance.levels.map(l =>
    '#EXT-X-STREAM-INF:BANDWIDTH=' + l.bitrate + ',RESOLUTION=' + l.width + 'x' + l.height +
    ',CODECS="hvc1.2.4.L153.B0"\n' + l.width + '.m3u8\n#VOD-BUDGET:' +
    l.width + '.m3u8:' + JSON.stringify(pairs)).join("\n");
  vi.stubGlobal("fetch", vi.fn(async () => new Response(master)));
  vi.stubGlobal("window", { location: { hostname: "localhost", origin: "http://localhost" } });
  let stop: (() => void) | undefined;
  try {
    stop = await attachHls(video, "/master.m3u8", { ...capability, hevc: true }, "hevc-sdr");
    hlsInstance.loadLevel = 1;
    const Controller = HlsMock.mock.calls.at(-1)![0].abrController;
    const abr = new Controller();
    abr.nextAutoLevel = 1;
    const receive = () => listeners.get(HlsMock.Events.FRAG_BUFFERED)?.(null, {
      frag: { type: "main", duration: 6 },
      stats: { total: 1_500_000, loading: { start: 0, end: 1000 } },
    });
    receive();
    receive();
    expect(abr.nextAutoLevel).toBe(3);
    abr.forcedAutoLevel = 0;
    abr.nextAutoLevel = 0;
    expect(abr.nextAutoLevel).toBe(0);
    abr.forcedAutoLevel = -1;
    events.get("seeking")!();
    expect(abr.nextAutoLevel).toBe(0);
    receive();
    expect(abr.nextAutoLevel).toBe(3);
    listeners.get(HlsMock.Events.ERROR)?.(null, { type: "networkError", fatal: false });
    expect(abr.nextAutoLevel).toBe(0);
    receive();
    receive();
    hlsInstance.nextLevel = 1;
    expect(abr.nextAutoLevel).toBe(0);
  } finally {
    stop?.();
    hlsInstance.levels = orig;
    hlsInstance.__resetAuto();
    vi.unstubAllGlobals();
  }
});
