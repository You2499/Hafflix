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
    expect(hlsInstance.currentLevel).toBe(-1);
  });

  it("exposes a quality controller that can lock and unlock rungs", async () => {
    await attachHls(video, "/master.m3u8", capability, "h264-sdr");
    const handle = getPlaybackHandle(video);
    expect(handle).toBeTruthy();
    handle?.setQualityLevel(1);
    // Immediate switch: locking sets currentLevel to jump immediately with flush
    expect(hlsInstance.nextLevel).toBe(1);
    expect(hlsInstance.currentLevel).toBe(1);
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

  it("selects 2160p directly when prior session bandwidth proves high throughput", () => {
    const variants = [
      { uri: "/1080p.m3u8", bandwidth: 5_400_000, averageBandwidth: 5_400_000, width: 1920, height: 1080, codecs: "hvc1.1.6.L123.B0", frameRate: 24, videoRange: "SDR", supplementalCodecs: null, name: "1080p" },
      { uri: "/2160p.m3u8", bandwidth: 22_600_000, averageBandwidth: 22_600_000, width: 3840, height: 2160, codecs: "hvc1.1.6.L123.B0", frameRate: 24, videoRange: "SDR", supplementalCodecs: null, name: "2160p" },
    ];
    saveRecentBandwidth(100_000_000); // 100 Mbps recorded from previous stream/probe
    const pick = probeStartIndex(variants, null, capability);
    expect(pick).toBe(1); // 2160p chosen directly!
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
    it("grants BBA energy discount on saturated buffer (>= 4 segments, e.g. 24s) with stable link", () => {
      // Rock-solid link (jitter 0.05 < 0.12) -> base headroom 1.15x
      // Buffer = 24s on 6s grid -> 4 segments -> discount 0.88x -> 1.15 * 0.88 = 1.012
      const headroom = calculateDynamicUpgradeHeadroom(0.05, 24, 6.0);
      expect(headroom).toBeCloseTo(1.012, 3);
    });

    it("applies healthy buffer discount (3-4 segments)", () => {
      // Jitter 0.10 -> base headroom 1.15x
      // Buffer = 18s on 6s grid -> 3 segments -> discount 0.95x -> 1.15 * 0.95 = 1.0925
      const headroom = calculateDynamicUpgradeHeadroom(0.10, 18, 6.0);
      expect(headroom).toBeCloseTo(1.0925, 4);
    });

    it("tightens headroom conservatively on thin buffer (< 2.5 segments)", () => {
      // Jitter 0.05 -> base headroom 1.15x
      // Buffer = 12s on 6s grid -> 2 segments (< 2.5) -> factor 1.15x -> 1.15 * 1.15 = 1.3225
      const headroom = calculateDynamicUpgradeHeadroom(0.05, 12, 6.0);
      expect(headroom).toBeCloseTo(1.3225, 4);
    });

    it("scales up headroom on jittery connections but still leverages buffer cushion", () => {
      // Jitter 0.35 -> base headroom min(1.60, 1.30 + 0.35) = 1.60
      // Thin buffer (10s) -> 1.60 * 1.15 = 1.84
      const thinHeadroom = calculateDynamicUpgradeHeadroom(0.35, 10, 6.0);
      expect(thinHeadroom).toBeCloseTo(1.84, 2);

      // Saturated buffer (24s) -> 1.60 * 0.88 = 1.408
      const saturatedHeadroom = calculateDynamicUpgradeHeadroom(0.35, 24, 6.0);
      expect(saturatedHeadroom).toBeCloseTo(1.408, 3);
    });

    it("adapts proportionally to non-standard pipeline segment durations", () => {
      // On a 4.0s segment grid, 16s buffer is 4 segments -> saturated!
      const headroom4s = calculateDynamicUpgradeHeadroom(0.05, 16, 4.0);
      expect(headroom4s).toBeCloseTo(1.012, 3);

      // On a 6.0s segment grid, 16s buffer is 2.67 segments -> moderate buffer (base headroom 1.15x)
      const headroom6s = calculateDynamicUpgradeHeadroom(0.05, 16, 6.0);
      expect(headroom6s).toBeCloseTo(1.15, 2);
    });
  });

  describe("evaluateBbaTransition", () => {
    it("upgrades when forward buffer is saturated (>= 18s) and not draining", () => {
      const result = evaluateBbaTransition({
        forwardBufferSeconds: 22,
        segmentDuration: 6.0,
        lastDownloadRatio: 0.8,
        currentLevel: 0,
        maxLevel: 2,
      });
      expect(result).toEqual({ action: "upgrade", targetLevel: 1 });
    });

    it("upgrades when forward buffer is healthy (>= 12s) and downloading fast", () => {
      const result = evaluateBbaTransition({
        forwardBufferSeconds: 14,
        segmentDuration: 6.0,
        lastDownloadRatio: 0.5, // 2x faster than real-time playback
        currentLevel: 1,
        maxLevel: 2,
      });
      expect(result).toEqual({ action: "upgrade", targetLevel: 2 });
    });

    it("holds current level when buffer is healthy but downloading near real-time rate", () => {
      const result = evaluateBbaTransition({
        forwardBufferSeconds: 13,
        segmentDuration: 6.0,
        lastDownloadRatio: 0.9,
        currentLevel: 1,
        maxLevel: 2,
      });
      expect(result).toEqual({ action: "hold", targetLevel: 1 });
    });

    it("forces downgrade when buffer falls below 1 segment (< 6s)", () => {
      const result = evaluateBbaTransition({
        forwardBufferSeconds: 5.0,
        segmentDuration: 6.0,
        lastDownloadRatio: 1.1,
        currentLevel: 2,
        maxLevel: 2,
      });
      expect(result).toEqual({ action: "downgrade", targetLevel: 1 });
    });

    it("performs emergency double-step downgrade on critical buffer (< 3s)", () => {
      const result = evaluateBbaTransition({
        forwardBufferSeconds: 2.2,
        segmentDuration: 6.0,
        lastDownloadRatio: 1.5,
        currentLevel: 2,
        maxLevel: 2,
      });
      expect(result).toEqual({ action: "downgrade", targetLevel: 0 });
    });
  });
});


