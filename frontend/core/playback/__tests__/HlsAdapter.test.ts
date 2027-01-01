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

import { attachHls, calculateDynamicUpgradeHeadroom, calculateThroughputJitter, evaluateBbaTransition, probeStartIndex } from "../HlsAdapter";
import { resetRecentBandwidthForTesting, saveRecentBandwidth } from "../../../lib/network-probe";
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
    resetRecentBandwidthForTesting();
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
    expect(hlsInstance.currentLevel).toBe(4); // assigning currentLevel would flush the buffer
  });

  it("exposes a quality controller that can lock and unlock rungs", async () => {
    await attachHls(video, "/master.m3u8", capability, "h264-sdr");
    const handle = getPlaybackHandle(video);
    expect(handle).toBeTruthy();
    handle?.setQualityLevel(1);
    // Smooth switch: sets nextLevel to clamped rung without zero-buffer playhead flush
    expect(hlsInstance.nextLevel).toBe(1);
    handle?.setQualityLevel(-1);
    expect(hlsInstance.nextLevel).toBe(-1);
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

  it("selects 2160p directly when prior session bandwidth proves high throughput", () => {
    const variants = [
      { uri: "/1080p.m3u8", bandwidth: 5_400_000, averageBandwidth: 5_400_000, width: 1920, height: 1080, codecs: "hvc1.1.6.L123.B0", frameRate: 24, videoRange: "SDR", supplementalCodecs: null, name: "1080p" },
      { uri: "/2160p.m3u8", bandwidth: 22_600_000, averageBandwidth: 22_600_000, width: 3840, height: 2160, codecs: "hvc1.1.6.L123.B0", frameRate: 24, videoRange: "SDR", supplementalCodecs: null, name: "2160p" },
    ];
    saveRecentBandwidth(100_000_000); // 100 Mbps recorded from previous stream/probe
    const pick = probeStartIndex(variants, null, capability);
    expect(pick).toBe(1);
    expect(probeStartIndex(variants, null, { ...capability, hevc4k: false })).toBe(0);
  });

  it("safely defaults to 1080p on cold start when network bandwidth is unprobed, avoiding stalls on slow links", () => {
    sessionStorage.clear();
    const variants = [
      { uri: "/1080p.m3u8", bandwidth: 5_800_000, averageBandwidth: 5_800_000, width: 1920, height: 1080, codecs: "hvc1.1.6.L123.B0", frameRate: 24, videoRange: "SDR", supplementalCodecs: null, name: "1080p" },
      { uri: "/1440p.m3u8", bandwidth: 13_800_000, averageBandwidth: 13_800_000, width: 2560, height: 1440, codecs: "hvc1.1.6.L123.B0", frameRate: 24, videoRange: "SDR", supplementalCodecs: null, name: "1440p" },
      { uri: "/2160p.m3u8", bandwidth: 27_800_000, averageBandwidth: 27_800_000, width: 3840, height: 2160, codecs: "hvc1.1.6.L123.B0", frameRate: 24, videoRange: "SDR", supplementalCodecs: null, name: "2160p" },
    ];
    // With 0 bandwidth samples, even a 4K display must safely start on 1080p (index 0)
    // to prevent a 30s buffering freeze on cellular/hotel WiFi
    const pick = probeStartIndex(variants, null, capability);
    expect(pick).toBe(0);
  });

  it("selects 2160p directly when prior session bandwidth proves high throughput", () => {
    const variants = [
      { uri: "/1080p.m3u8", bandwidth: 5_800_000, averageBandwidth: 5_800_000, width: 1920, height: 1080, codecs: "hvc1.1.6.L123.B0", frameRate: 24, videoRange: "SDR", supplementalCodecs: null, name: "1080p" },
      { uri: "/1440p.m3u8", bandwidth: 13_800_000, averageBandwidth: 13_800_000, width: 2560, height: 1440, codecs: "hvc1.1.6.L123.B0", frameRate: 24, videoRange: "SDR", supplementalCodecs: null, name: "1440p" },
      { uri: "/2160p.m3u8", bandwidth: 27_800_000, averageBandwidth: 27_800_000, width: 3840, height: 2160, codecs: "hvc1.1.6.L123.B0", frameRate: 24, videoRange: "SDR", supplementalCodecs: null, name: "2160p" },
    ];
    saveRecentBandwidth(50_000_000); // 50 Mbps proven
    const pick = probeStartIndex(variants, null, capability);
    expect(pick).toBe(2); // 2160p chosen directly!
  });

  it("selects 1440p directly when bandwidth is proven sufficient for QHD but not 4K", () => {
    const variants = [
      { uri: "/1080p.m3u8", bandwidth: 5_800_000, averageBandwidth: 5_800_000, width: 1920, height: 1080, codecs: "hvc1.1.6.L123.B0", frameRate: 24, videoRange: "SDR", supplementalCodecs: null, name: "1080p" },
      { uri: "/1440p.m3u8", bandwidth: 13_800_000, averageBandwidth: 13_800_000, width: 2560, height: 1440, codecs: "hvc1.1.6.L123.B0", frameRate: 24, videoRange: "SDR", supplementalCodecs: null, name: "1440p" },
      { uri: "/2160p.m3u8", bandwidth: 27_800_000, averageBandwidth: 27_800_000, width: 3840, height: 2160, codecs: "hvc1.1.6.L123.B0", frameRate: 24, videoRange: "SDR", supplementalCodecs: null, name: "2160p" },
    ];
    saveRecentBandwidth(20_000_000); // 20 Mbps proven (qualifies for 1440p 13.8M * 1.25 = 17.25M, not 4K 27.8M * 1.25 = 34.75M)
    const pick = probeStartIndex(variants, null, capability);
    expect(pick).toBe(1); // 1440p chosen directly!
  });

  it("allows 2160p stream on 1080p display when high bandwidth is proven (supersampling)", () => {
    saveRecentBandwidth(150_000_000); // 150 Mbps
    const fhdCapability: BrowserCapability = {
      ...capability,
      maxWidth: 1920,
      maxHeight: 1080,
    };
    const variants = [
      { uri: "/1080p.m3u8", bandwidth: 5_800_000, averageBandwidth: 5_800_000, width: 1920, height: 1080, codecs: "hvc1.1.6.L123.B0", frameRate: 24, videoRange: "SDR", supplementalCodecs: null, name: "1080p" },
      { uri: "/1440p.m3u8", bandwidth: 13_800_000, averageBandwidth: 13_800_000, width: 2560, height: 1440, codecs: "hvc1.1.6.L123.B0", frameRate: 24, videoRange: "SDR", supplementalCodecs: null, name: "1440p" },
      { uri: "/2160p.m3u8", bandwidth: 27_800_000, averageBandwidth: 27_800_000, width: 3840, height: 2160, codecs: "hvc1.1.6.L123.B0", frameRate: 24, videoRange: "SDR", supplementalCodecs: null, name: "2160p" },
    ];
    const pick = probeStartIndex(variants, null, fhdCapability);
    expect(pick).toBe(2); // Never clamped by screen height: 4K supersamples on 1080p screens!
  });
});

describe("Dynamic Adaptation (BBA, Jitter & Segment Proportionality)", () => {
  describe("calculateThroughputJitter", () => {
    it("returns default 0.15 for fewer than 3 samples", () => {
      expect(calculateThroughputJitter([])).toBe(0.15);
      expect(calculateThroughputJitter([50_000_000])).toBe(0.15);
      expect(calculateThroughputJitter([50_000_000, 52_000_000])).toBe(0.15);
    });

    it("reports near-zero jitter on rock-solid connections", () => {
      const stableSamples = [50_000_000, 50_500_000, 49_800_000, 50_200_000];
      const jitter = calculateThroughputJitter(stableSamples);
      expect(jitter).toBeLessThan(0.02); // less than 2% variation
    });

    it("accurately detects high jitter on volatile connections", () => {
      const volatileSamples = [20_000_000, 75_000_000, 15_000_000, 80_000_000];
      const jitter = calculateThroughputJitter(volatileSamples);
      expect(jitter).toBeGreaterThan(0.5); // high coefficient of variation
    });
  });

  describe("calculateDynamicUpgradeHeadroom", () => {
    it("preserves a reserve for volatile links with a full buffer", () => {
      const headroom = calculateDynamicUpgradeHeadroom(0.50, 24, 6.0);
      expect(headroom).toBeCloseTo(1.175);
    });

    it("caps jitter reserve at 20 percent", () => {
      const headroom = calculateDynamicUpgradeHeadroom(0.85, 14, 6.0);
      expect(headroom).toBe(1.20);
    });

    it("returns 1.20x headroom conservatively on thin buffer (< 2 segments)", () => {
      const headroom = calculateDynamicUpgradeHeadroom(0.10, 8, 6.0);
      expect(headroom).toBe(1.20);
    });

    it("adapts proportionally to non-standard pipeline segment durations", () => {
      const headroom4s = calculateDynamicUpgradeHeadroom(0.99, 12, 4.0);
      expect(headroom4s).toBe(1.20);

      const headroom8s = calculateDynamicUpgradeHeadroom(0.01, 12, 8.0);
      expect(headroom8s).toBe(1.20);
    });
  });

  describe("evaluateBbaTransition", () => {
    it("upgrades when forward buffer is saturated (>= 3.5 segments) — no other input", () => {
      const result = evaluateBbaTransition({
        forwardBufferSeconds: 22,
        segmentDuration: 6.0,
        currentLevel: 0,
        maxLevel: 2,
      });
      expect(result).toEqual({ action: "upgrade", targetLevel: 1 });
    });

    it("holds at the old 2.5-segment bar (climbs launch from deep water now)", () => {
      const result = evaluateBbaTransition({
        forwardBufferSeconds: 20,
        segmentDuration: 6.0,
        currentLevel: 0,
        maxLevel: 2,
      });
      expect(result).toEqual({ action: "hold", targetLevel: 0 });
    });

    it("holds below saturation even on a healthy buffer (dead zone, no flap)", () => {
      const result = evaluateBbaTransition({
        forwardBufferSeconds: 14,
        segmentDuration: 6.0,
        currentLevel: 1,
        maxLevel: 2,
      });
      expect(result).toEqual({ action: "hold", targetLevel: 1 });
    });

    it("holds current level in the dead zone", () => {
      const result = evaluateBbaTransition({
        forwardBufferSeconds: 13,
        segmentDuration: 6.0,
        currentLevel: 1,
        maxLevel: 2,
      });
      expect(result).toEqual({ action: "hold", targetLevel: 1 });
    });

    it("forces downgrade when buffer falls below 1 segment (< 6s)", () => {
      const result = evaluateBbaTransition({
        forwardBufferSeconds: 5.0,
        segmentDuration: 6.0,
        currentLevel: 2,
        maxLevel: 2,
      });
      expect(result).toEqual({ action: "downgrade", targetLevel: 1 });
    });

    it("performs emergency double-step downgrade on critical buffer (< 3s)", () => {
      const result = evaluateBbaTransition({
        forwardBufferSeconds: 2.2,
        segmentDuration: 6.0,
        currentLevel: 2,
        maxLevel: 2,
      });
      expect(result).toEqual({ action: "downgrade", targetLevel: 0 });
    });
  });

  describe("Native HLS BBA & Telemetry", () => {
    it("releases the native battery limit in steps and respects gaps, seeking and manual mode", async () => {
      HlsMock.isSupported.mockReturnValue(false);
      vi.useFakeTimers();
      const master = [
        "#EXTM3U",
        ...[720, 1080, 2160].flatMap((height, index) => [
          `#EXT-X-STREAM-INF:BANDWIDTH=${[2, 5, 15][index]}000000,RESOLUTION=${height * 16 / 9}x${height},CODECS="hvc1.2.4.L150.B0"`,
          `${height}.m3u8`,
        ]),
      ].join("\n");
      vi.stubGlobal("fetch", vi.fn(async () => new Response(master)));
      let ahead = 10;
      const callbacks = new Map<string, () => void>();
      const nativeVideo = {
        ...video,
        addEventListener: (event: string, callback: () => void) => callbacks.set(event, callback),
        removeEventListener: (event: string) => callbacks.delete(event),
        src: "", paused: true, seeking: false, currentTime: 10,
        buffered: { length: 2, start: (i: number) => i ? 70 : 0, end: (i: number) => i ? 100 : 10 + ahead },
        videoWidth: 3840, videoHeight: 2160, webkitPreferredPeakBitRate: 0,
      };
      const el = nativeVideo as unknown as HTMLVideoElement;
      let cleanup: (() => void) | undefined;
      try {
        cleanup = await attachHls(el, "/media/test/master.m3u8", capability, "hevc-sdr");
        const handle = getPlaybackHandle(el)!;
        const tick = () => {
          vi.advanceTimersByTime(2600);
          callbacks.get("timeupdate")!();
        };
        nativeVideo.paused = false;
        ahead = 2;
        tick();
        expect(handle.getSnapshot().nextAutoLevel).toBe(0);
        expect(nativeVideo.webkitPreferredPeakBitRate).toBe(2_100_000);
        ahead = 12;
        tick();
        expect(handle.getSnapshot().nextAutoLevel).toBe(0);
        ahead = 26;
        tick();
        expect(handle.getSnapshot().nextAutoLevel).toBe(1);
        tick();
        expect(nativeVideo.webkitPreferredPeakBitRate).toBe(0);
        ahead = 4;
        tick();
        expect(handle.getSnapshot().nextAutoLevel).toBe(1);
        callbacks.get("seeked")!();
        expect(nativeVideo.webkitPreferredPeakBitRate).toBe(0);
        handle.setQualityLevel(2);
        tick();
        expect(nativeVideo.webkitPreferredPeakBitRate).toBe(0);
      } finally {
        cleanup?.();
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
      expect(callbacks.size).toBe(0);
    });

    it("populates telemetry fields in getSnapshot() for Native HLS matching Hls.js", async () => {
      HlsMock.isSupported.mockReturnValue(false);
      const nativeVideo = {
        ...video,
        src: "",
        paused: false,
        seeking: false,
        currentTime: 10,
        buffered: {
          length: 1,
          start: () => 0,
          end: () => 50, // 40s forward buffer
        },
        videoWidth: 2560,
        videoHeight: 1072,
        webkitPreferredPeakBitRate: 0,
      } as unknown as HTMLVideoElement;

      await attachHls(nativeVideo, "/media/test/master.m3u8", capability, "hevc-sdr");
      const handle = getPlaybackHandle(nativeVideo);
      expect(handle).toBeTruthy();
      expect(handle?.engine).toBe("native");

      const snap = handle?.getSnapshot();
      expect(snap).toBeTruthy();
      expect(snap?.engine).toBe("native");
      expect(snap?.autoEnabled).toBe(true);
      expect(snap?.segmentDuration).toBe(6.0);
      expect(snap?.dynamicHeadroom).toBe(1.00); // saturated 40s buffer -> 1.00x
      expect(typeof snap?.throughputJitter).toBe("number");
      expect(snap?.nextAutoLevel).toBeGreaterThanOrEqual(0);
    });

    it("un-caps peak bitrate to permit 4K raster when user locks 2160p on Native HLS", async () => {
      HlsMock.isSupported.mockReturnValue(false);
      const nativeVideo = {
        ...video,
        src: "",
        paused: false,
        seeking: false,
        currentTime: 0,
        buffered: { length: 0 },
        videoWidth: 1920,
        videoHeight: 1080,
        webkitPreferredPeakBitRate: 5_000_000,
      } as unknown as HTMLVideoElement;

      await attachHls(nativeVideo, "/media/test/master.m3u8", capability, "hevc-sdr");
      const handle = getPlaybackHandle(nativeVideo);
      expect(handle).toBeTruthy();

      // Lock to rung 1
      handle?.setQualityLevel(1);
      expect(handle?.getQualityLevel()).toBe(1);

      // Return to auto
      handle?.setQualityLevel(-1);
      expect(handle?.getQualityLevel()).toBe(-1);
      expect((nativeVideo as HTMLVideoElement & { webkitPreferredPeakBitRate: number }).webkitPreferredPeakBitRate).toBe(0);
      const snap = handle?.getSnapshot();
      expect(snap?.autoEnabled).toBe(true);
    });
  });
});


