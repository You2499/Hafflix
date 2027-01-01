import Hls, { type Events, type FragBufferedData } from "hls.js";
import { fitsBudget } from "./segmentBudget";
import type { QualityLevel } from "@/components/player/QualityMenu";
import type { BrowserCapability, MediaFamily } from "@/types/v3";
import {
  clearPlaybackHandle,
  setPlaybackHandle,
  type PlaybackHandle,
  type PlaybackSnapshot,
} from "./playbackHandle";
import {
  estimateResourceBandwidthBps,
  getLastSegmentAgeMs,
  getLastSegmentBitrate,
  getRecentResourceSegmentSamples,
  matchVariant,
  parseMasterPlaylist,
  type ParsedVariant,
} from "./playlist";
import { getProbedBandwidth, getRecentBandwidth, saveRecentBandwidth, titleProbePending } from "../../lib/network-probe";
import { fetchWithTimeout } from "../../lib/api-client";
import { PLAYER_ABR_VERSION } from "./playbackVersion";

// Manifest probe budget: attach must never hang forever behind a stalled
// tunnel — a slow master delays first frame and burns the autoplay window.
const MANIFEST_TIMEOUT_MS = 8000;

function matchesFamily(
  family: MediaFamily | null,
  codec: string | undefined,
  range?: string | null,
): boolean {
  if (!codec || !family) return true;
  if (family === "h264-sdr") return codec.includes("avc1");
  if (family === "av1-sdr" || family === "av1-hdr10") return codec.includes("av01");
  if (
    !codec.includes("hvc1") &&
    !codec.includes("hev1") &&
    !codec.includes("dvh1") &&
    !codec.includes("dvhe")
  ) {
    return false;
  }
  // HEVC families must also match dynamic range: without this an SDR
  // request keeps PQ variants (Invite mis-steer into HDR) and vice versa.
  // Unknown range passes through (older/generated manifests).
  if (family === "hevc-sdr") return range == null || range === "SDR";
  if (family === "hevc-hdr10") return range == null || range === "PQ";
  if (family === "hevc-hlg") return range == null || range === "HLG";
  return true;
}

function mseSupportsFamily(family: MediaFamily | null, capability: BrowserCapability): boolean {
  if (!capability.mse) return false;
  if (typeof MediaSource === "undefined" || typeof MediaSource.isTypeSupported !== "function") {
    return true;
  }
  if (!family || family === "h264-sdr") {
    return (
      MediaSource.isTypeSupported('video/mp4; codecs="avc1.640028"') ||
      MediaSource.isTypeSupported('video/mp4; codecs="avc1.42E01E,mp4a.40.2"')
    );
  }
  if (family === "av1-sdr" || family === "av1-hdr10") {
    return (
      MediaSource.isTypeSupported('video/mp4; codecs="av01.0.05M.08"') ||
      MediaSource.isTypeSupported('video/mp4; codecs="av01.0.04M.08"')
    );
  }
  if (family.startsWith("dolby-vision")) {
    return (
      MediaSource.isTypeSupported('video/mp4; codecs="dvh1.05.06"') ||
      MediaSource.isTypeSupported('video/mp4; codecs="dvhe.05.06"') ||
      MediaSource.isTypeSupported('video/mp4; codecs="dvh1.08.06"') ||
      MediaSource.isTypeSupported('video/mp4; codecs="dvhe.08.06"')
    );
  }
  return (
    MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L93.B0"') ||
    MediaSource.isTypeSupported('video/mp4; codecs="hvc1.2.4.L153.B0"') ||
    MediaSource.isTypeSupported('video/mp4; codecs="hev1.1.6.L93.B0"')
  );
}

function shouldUseHlsJs(capability: BrowserCapability, family: MediaFamily | null): boolean {
  // iPadOS in desktop mode reports a Macintosh UA *and* a working
  // MediaSource, which would route iPads to hls.js+MSE — where HEVC/DV
  // transmuxing is broken. Native HLS is always the correct engine there.
  if (isIosDevice()) return false;
  return Boolean(Hls.isSupported() && mseSupportsFamily(family, capability));
}

/**
 * iPhone/iPod, or iPad masquerading as Macintosh (desktop mode: Macintosh
 * UA + multi-touch). Exported for unit testing.
 */
export function isIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  const touchPoints = (navigator as Navigator & { maxTouchPoints?: number }).maxTouchPoints ?? 0;
  return /Macintosh/.test(ua) && touchPoints > 1;
}

function emitLevels(video: HTMLVideoElement, levels: QualityLevel[], family: MediaFamily | null): void {
  if (typeof video.dispatchEvent !== "function") return;
  video.dispatchEvent(new CustomEvent("hls-levels", { detail: { levels, family } }));
}

function emitLevelSwitched(
  video: HTMLVideoElement,
  detail: { height: number; width?: number; bitrate: number; levelIndex: number; auto: boolean },
): void {
  if (typeof video.dispatchEvent !== "function") return;
  video.dispatchEvent(new CustomEvent("hls-level-switched", { detail }));
}

function emitEngine(video: HTMLVideoElement, label: string): void {
  if (typeof video.dispatchEvent !== "function") return;
  video.dispatchEvent(new CustomEvent("playback-engine", { detail: { label } }));
}

// Timer helper that works in browsers and in node-based unit tests.
function later(callback: () => void, delayMs: number): void {
  const schedule =
    typeof window !== "undefined" && typeof window.setTimeout === "function"
      ? window.setTimeout.bind(window)
      : setTimeout;
  schedule(callback, delayMs);
}

// hls.js types several level fields as string | string[] — playlists carry
// single values, so take the first when an array shows up.
function first(value: string | string[] | null | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function toQualityLevels(
  items: Array<{ height?: number | null; width?: number | null; bitrate?: number | null; averageBitrate?: number | null; name?: string | null }>,
): QualityLevel[] {
  return items.map((item, index) => ({
    index,
    height: item.height ?? 0,
    width: item.width ?? undefined,
    bitrate: item.bitrate ?? undefined,
    averageBitrate: item.averageBitrate ?? undefined,
    name: item.name || `${item.height ?? 0}p`,
  }));
}

// ---------------------------------------------------------------------------
// Prefer the best sustainable starting stream, leaving some capacity for bursts.
export function sustainableIndex(
  variants: ParsedVariant[], bps: number, capability?: BrowserCapability | null,
): number {
  let pick = -1;
  variants.forEach((v, index) => {
    // Start below UHD when the device could only prove smooth HD decode.
    // hls.js can still adapt using the actual stream profile and frame rate.
    if ((v.width ?? 0) >= 3800 || (v.height ?? 0) >= 2160) {
      if (v.codecs?.includes("avc1") && capability?.h2644k === false) return;
      if (/hvc1|hev1/.test(v.codecs ?? "") && capability?.hevc4k === false) return;
    }
    const average = v.averageBandwidth || v.bandwidth;
    const required = v.budget ? average * 1.15 : Math.max(average * 1.15, v.bandwidth * 0.8);
    if (v.budget && !fitsBudget(v.budget, {
      at: 0, buffer: 0, speed: 1, bps, latency: 0.15, jitter: 0.1, startup: true,
    })) return;
    if (required > 0 && bps >= required && (pick < 0 ||
        (v.width || 0) >= (variants[pick]?.width || 0))) pick = index;
  });
  return Math.max(0, pick);
}

function isLocalOrigin(): boolean {
  if (typeof window === "undefined" || !window.location) return false;
  // A remote LAN client can still be on slow Wi-Fi.
  return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(window.location.hostname);
}

function priorBandwidthBps(assetId: string | null): number | null {
  // Modal pre-probe wins: measured against this title's own segments
  if (assetId) {
    const probed = getProbedBandwidth(assetId);
    if (probed && probed > 0) return probed;
  }
  // Persistent recent session bandwidth (saved from prior plays):
  const recent = getRecentBandwidth();
  if (recent && recent > 0) return recent;

  const res = estimateResourceBandwidthBps();
  if (res && res > 0) return res;

  const nav = typeof navigator !== "undefined"
    ? (navigator as Navigator & { connection?: { downlink?: number } }).connection
    : undefined;
  const downlink = nav?.downlink;
  if (downlink && downlink > 0) return downlink * 1_000_000;
  return null;
}

function assetIdFromManifest(manifestUrl: string): string | null {
  const match = manifestUrl.match(/\/media\/([^/]+)\//);
  return match ? match[1] : null;
}

export function probeStartIndex(
  variants: ParsedVariant[],
  assetId: string | null = null,
  capability?: BrowserCapability | null,
): number {
  if (variants.length === 0) return -1;
  if (isLocalOrigin()) return sustainableIndex(variants, Infinity, capability);
  const prior = priorBandwidthBps(assetId);
  return prior && prior > 0 ? sustainableIndex(variants, prior, capability) : 0;
}

export interface BbaEvaluationParams {
  forwardBufferSeconds: number;
  segmentDuration?: number;
  currentLevel: number;
  maxLevel: number;
}

export interface BbaEvaluationResult {
  action: "upgrade" | "downgrade" | "hold";
  targetLevel: number;
}

/** Buffer pressure signal. Throughput and decoder checks gate promotions. */
export function evaluateBbaTransition({
  forwardBufferSeconds,
  segmentDuration = 6.0,
  currentLevel,
  maxLevel,
}: BbaEvaluationParams): BbaEvaluationResult {
  const segDur = Math.max(2.0, segmentDuration);

  // 1. Critical stall prevention — buffer nearly gone:
  if (forwardBufferSeconds < Math.min(3.0, segDur * 0.5) && currentLevel > 0) {
    return { action: "downgrade", targetLevel: Math.max(0, currentLevel - 2) };
  }
  // 2. Stall prevention — less than one segment of cushion:
  if (forwardBufferSeconds < segDur * 1.0 && currentLevel > 0) {
    return { action: "downgrade", targetLevel: currentLevel - 1 };
  }

  // 3. A full buffer permits one step up, subject to decode and network checks.
  if (currentLevel < maxLevel && forwardBufferSeconds >= segDur * 3.5) {
    return { action: "upgrade", targetLevel: currentLevel + 1 };
  }

  return { action: "hold", targetLevel: currentLevel };
}

// Only the buffered range containing the playhead can prevent a stall.
// A separate range after a seek is unavailable until the gap is filled.
function playableSeconds(video: HTMLVideoElement): number {
  const { currentTime, buffered } = video;
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) <= currentTime && buffered.end(i) >= currentTime) {
      return buffered.end(i) - currentTime;
    }
  }
  return 0;
}

function bufferedToEnd(video: HTMLVideoElement, seconds: number): boolean {
  return Number.isFinite(video.duration) && video.duration > 0 &&
    video.currentTime + seconds >= video.duration - 0.1;
}

const UPGRADE_DWELL_MS = 2000;

/**
 * Calculates throughput jitter (coefficient of variation: stdDev / mean).
 * Returns a value between 0.0 (rock solid) and ~1.0+ (highly volatile).
 * Falls back to 0.15 (moderate broadband default) if fewer than 3 samples.
 */
export function calculateThroughputJitter(samples: number[]): number {
  if (samples.length < 3) return 0.15;
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  if (mean <= 0) return 0.15;
  const variance =
    samples.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) /
    samples.length;
  const stdDev = Math.sqrt(variance);
  return stdDev / mean;
}

/** Keep a bounded reserve on bursty links, even with a full buffer. */
export function calculateDynamicUpgradeHeadroom(
  jitter: number,
  fwdSeconds: number,
  segmentDuration: number = 6.0,
): number {
  const count = fwdSeconds / Math.max(2, segmentDuration);
  const bufferReserve = count >= 3 ? 0 : count >= 2 ? 0.05 : 0.20;
  const jitterReserve = Math.min(0.20, Math.max(0, jitter - 0.15) * 0.5);
  return 1 + Math.max(bufferReserve, jitterReserve);
}

// Hand the already fetched master to hls.js once. Its normal loader
// handles media playlists, retries, authentication and range requests.
function firstManifest(text: string | undefined) {
  const Base = Hls.DefaultConfig?.loader;
  if (!text || !Base) return {};
  let first = text;
  class PlaylistLoader extends Base {
    override load(...args: Parameters<InstanceType<typeof Base>["load"]>) {
      const [context, , callbacks] = args;
      if (!first || !("type" in context) || context.type !== "manifest") {
        return super.load(...args);
      }
      const data = first;
      first = "";
      this.context = context;
      const now = performance.now();
      const stats = this.stats;
      stats.loading.start = stats.loading.first = stats.loading.end = now;
      stats.loaded = stats.total = new TextEncoder().encode(data).length;
      queueMicrotask(() => {
        if (this.context === context && this.stats && !stats.aborted) {
          callbacks.onSuccess({ url: context.url, data, code: 200 }, stats, context, null);
        }
      });
    }
  }
  return { loader: PlaylistLoader };
}

async function supportedRasters(variants: ParsedVariant[], mse: boolean) {
  const rejected = new Set<number>();
  const verified = new Set<number>();
  if (typeof navigator === "undefined" || !navigator.mediaCapabilities?.decodingInfo) return { rejected, verified };
  const probes = variants.map(async (v) => {
    const codec = v.codecs?.split(",")[0]?.trim();
    if (!codec || !v.width || !v.height || !v.frameRate || !v.bandwidth) return;
    try {
      const info = await navigator.mediaCapabilities.decodingInfo({
        type: mse ? "media-source" : "file",
        video: {
          contentType: 'video/mp4; codecs="' + codec + '"',
          width: v.width, height: v.height, bitrate: v.bandwidth, framerate: v.frameRate,
          ...(v.videoRange === "PQ" ? { transferFunction: "pq" as const }
            : v.videoRange === "HLG" ? { transferFunction: "hlg" as const } : {}),
        },
      });
      if (!info.supported || info.smooth === false) rejected.add(v.width);
      else if (info.smooth) verified.add(v.width);
    } catch { /* Older clients can lack this configuration type. */ }
  });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([Promise.all(probes), new Promise(resolve => {
      timeout = setTimeout(resolve, 350);
    })]);
    return { rejected: new Set(rejected), verified: new Set(verified) };
  } finally {
    clearTimeout(timeout);
  }
}

function attachHlsJs(
  video: HTMLVideoElement,
  manifestUrl: string,
  family: MediaFamily | null,
  startLevel: number,
  ticket?: string,
  manifestText?: string,
  rejected = new Set<number>(),
  startWidth?: number,
  variants: ParsedVariant[] = [],
): () => void {
  // Tickets live 6h; a film plus pauses fits, but a stale attach-time copy
  // would 401 mid-film after a rotation. Read fresh on every request so a
  // refreshed ticket elsewhere takes effect without re-attaching.
  const readTicket = (): string | undefined => {
    try {
      const aid = assetIdFromManifest(manifestUrl);
      if (aid && typeof sessionStorage !== "undefined") {
        return sessionStorage.getItem(`hafflix_ticket_${aid}`) ?? ticket;
      }
    } catch {
      // ignore
    }
    return ticket;
  };

  // A nextLoadLevel hint alone can be overwritten between fragment events.
  // Bound only promotions. Retain hls.js bandwidth estimation, emergency
  // abandonment, decoder limits and the one-fragment forced level setter.
  const budgets = new Map(variants.filter(v => v.budget).map(v => [v.width, v.budget!]));
  // Mixed codec masters may contain two different tracks of the same width.
  // Use the standard HLS controller if any level lacks an unambiguous budget.
  if (budgets.size !== variants.length) budgets.clear();
  let forecastLevel = -1;
  let validUntil = 0;
  let batteryCeiling = Infinity;
  let decisionReason = "Startup bandwidth estimate";
  let lastBuffer = 0;
  let growing = false;
  let measuredLoads = 0;
  let earlySample: FragBufferedData | null = null;
  const Abr = Hls.DefaultConfig?.abrController;
  const hls = new Hls({
    ...(Abr && {
      abrController: class extends Abr {
        protected override onFragBuffered(event: Events.FRAG_BUFFERED, data: FragBufferedData) {
          super.onFragBuffered(event, data);
          // The stream controller schedules the next request synchronously
          // after ABR. Supply the fresh decision before it reads nextAutoLevel.
          if (budgets.size && !data.frag.bitrateTest && !data.stats.aborted) {
            earlySample = data;
            observeBuffered(data);
          }
        }
        override get nextAutoLevel() {
          const forced = this.forcedAutoLevel;
          const planned = super.nextAutoLevel;
          if (forced >= 0 || !budgets.size || fpsDropNoted || !hls.autoLevelEnabled) {
            return Math.min(batteryCeiling, planned);
          }
          // hls.js requests the next level *before* our FRAG_BUFFERED
          // listener runs. Cover that first decision and a seek's empty
          // buffer with the measured cost of the new starting position.
          if (video.seeking || Date.now() - lastSeekEndAt < 2500 || !fragmentsBufferedCount) {
            return restartTarget() ?? Math.min(batteryCeiling, planned);
          }
          // A fresh fragment forecast can displace a whole-title peak estimate.
          // Always honor forced levels (including hls.js emergency abandonment).
          if (forecastLevel >= 0 && Date.now() < validUntil &&
              forecastLevel <= hls.maxAutoLevel && !hls.levels[forecastLevel]?.loadError) {
            return Math.min(batteryCeiling, forecastLevel);
          }
          return Math.min(batteryCeiling, planned);
        }
        override set nextAutoLevel(level: number) {
          super.nextAutoLevel = level;
        }
      },
    }),
    ...firstManifest(manifestText),
    enableWorker: true,
    lowLatencyMode: false,
    capLevelToPlayerSize: false,
    // The built-in FPS controller leaves autoLevelCapping set after a
    // transient drop. Use our recoverable decoder guard instead.
    capLevelOnFPSDrop: false,
    useMediaCapabilities: true,
    startLevel: -1,
    xhrSetup: (xhr) => {
      xhr.withCredentials = true;
      const liveTicket = readTicket();
      if (liveTicket) {
        xhr.setRequestHeader("Authorization", `Bearer ${liveTicket}`);
        xhr.setRequestHeader("x-playback-ticket", liveTicket);
      }
    },
    abrEwmaDefaultEstimate: isLocalOrigin()
      ? 60_000_000
      : Math.min(200_000_000, priorBandwidthBps(assetIdFromManifest(manifestUrl)) ?? 3_000_000),
    abrEwmaDefaultEstimateMax: 200_000_000,
    abrEwmaFastVoD: 3,
    abrEwmaSlowVoD: 9,
    abrBandWidthFactor: 0.95,
    abrBandWidthUpFactor: 0.85,
    maxStarvationDelay: 4,
    maxLoadingDelay: 4,
    // Disable prefetching during startup to eliminate in-flight fragment aborts
    startFragPrefetch: false,
    backBufferLength: 20,
    maxBufferLength: 30,
    maxMaxBufferLength: 60,
    maxBufferSize: 100 * 1024 * 1024,
    maxBufferHole: 0.5,
    // Append watchdog: a SourceBuffer stuck `updating` without updateend
    // parks the stream in PARSING forever (FRAG_BUFFERED never fires and no
    // further fragments load). Local appends finish in ms; 15s stuck means
    // wedged — abort and surface an error instead of silent death.
    appendTimeout: 15000,
  });

  (video as unknown as { _hls?: Hls })._hls = hls;
  let fragmentBitrate: number | null = null;
  let lastSwitchAt = 0;
  // Seek grace: scrubbing empties the tank by definition. Hold the rung while
  // seeking and briefly after, until the first post-seek fragment can land —
  // otherwise every scrub reads as an emergency and walks to rung 0.
  let lastSeekEndAt = 0;
  let hlsDestroyed = false;
  const clearForecast = () => { forecastLevel = -1; };
  const onSeeked = () => {
    clearForecast();
    batteryCeiling = Infinity;
    lastSeekEndAt = Date.now();
    lastBuffer = 0;
    growing = false;
    measuredLoads = 0;
    badIntervals = 0;
    fpsDropNoted = false;
    lastFpsCheckAt = 0;
    throughputSamples.length = 0;
  };
  let errorStreak = 0;
  let fragmentsBufferedCount = 0;
  let pendingManualLevel: number | null = null;
  let lastFragBufferedAt = 0;
  // Decoder health gates upgrades and feeds playback stats.
  let fpsDropNoted = false;
  let badIntervals = 0;
  let lastDecodedFrames = 0;
  let lastDroppedFrames = 0;
  let lastFpsCheckAt = 0;

  // Sliding window of throughput samples for Stats-for-Nerds telemetry.
  const throughputSamples: number[] = [];
  const MAX_THROUGHPUT_SAMPLES = 8;

  const recordThroughputSample = (bps: number) => {
    if (!bps || bps <= 0 || !Number.isFinite(bps)) return;
    throughputSamples.push(bps);
    if (throughputSamples.length > MAX_THROUGHPUT_SAMPLES) {
      throughputSamples.shift();
    }
  };

  const getThroughputJitter = (): number => {
    return calculateThroughputJitter(throughputSamples);
  };

  /**
   * Pipeline-aware segment duration.
   * Hafflix pipeline encodes on a standard 6.0s (or 6.006s) CMAF grid.
   */
  const getSegmentDuration = (): number => {
    const cur = hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel;
    const level = hls.levels?.[cur];
    const target = level?.details?.averagetargetduration || level?.details?.targetduration;
    if (typeof target === "number" && target > 0) return target;
    return 6.0;
  };

  const getDynamicUpgradeHeadroom = (fwdSeconds: number, segmentDuration: number): number => {
    return calculateDynamicUpgradeHeadroom(getThroughputJitter(), fwdSeconds, segmentDuration);
  };

  const restartTarget = () => {
    if (errorStreak || !hls.levels.length || !(hls.bandwidthEstimate > 0)) return null;
    const at = video.currentTime;
    const speed = Math.max(1, Math.abs(video.playbackRate || 1));
    const buffer = playableSeconds(video);
    const opening = !fragmentsBufferedCount && !video.seeking && !lastSeekEndAt;
    const limit = opening && hls.loadLevel >= 0 ? Math.min(hls.maxAutoLevel, hls.loadLevel)
      : hls.maxAutoLevel;
    const state = {
      at, buffer: buffer < 3 ? 0 : buffer, startup: buffer < 3, speed,
      bps: hls.bandwidthEstimate, latency: Math.max(0, hls.ttfbEstimate || 0) / 1000,
      jitter: getThroughputJitter(),
    };
    for (let i = limit; i >= 0; i--) {
      const level = hls.levels[i];
      const budget = budgets.get(level.width);
      if (budget && !level.loadError && fitsBudget(budget, state)) return i;
    }
    return null;
  };

  const engineLabel = family ? `HLS.js ABR · ${family}` : "HLS.js ABR";

  // Never flush a healthy buffer to promote or set a bitrate floor.
  const enforceBbaTarget = () => {
    clearForecast();
    if (!hls.autoLevelEnabled || video.seeking || Date.now() - lastSeekEndAt < 2500) return;
    const levels = hls.levels ?? [];
    const current = hls.loadLevel >= 0 ? hls.loadLevel : hls.currentLevel;
    if (current < 0 || levels.length < 2 || !fragmentsBufferedCount) return;
    batteryCeiling = current;
    const segmentDuration = getSegmentDuration();
    const fwd = playableSeconds(video);
    if (bufferedToEnd(video, fwd)) return;
    const maxLevel = Math.min(levels.length - 1, hls.maxAutoLevel ?? levels.length - 1);
    const speed = Math.max(1, Math.abs(video.playbackRate || 1));
    const bps = hls.bandwidthEstimate / speed;
    const cushion = fwd / speed;
    let decision = evaluateBbaTransition({
      forwardBufferSeconds: cushion, segmentDuration, currentLevel: current, maxLevel,
    });
    decisionReason = current >= maxLevel ? "Highest available quality" : "Building buffer";
    if (budgets.size && levels.every(level => budgets.has(level.width)) &&
        !fpsDropNoted && measuredLoads >= 1 &&
        Date.now() - lastFragBufferedAt < 12000 && cushion >= 3 && !errorStreak) {
      // Samples include request latency. Use the lower recent throughput
      // and also budget TTFB for each upcoming request on long-RTT links.
      const measured = Math.min(hls.bandwidthEstimate, ...throughputSamples.slice(-2));
      const state = {
        at: video.currentTime, buffer: fwd, speed, bps: measured,
        latency: Math.max(0, hls.ttfbEstimate || 0) / 1000, jitter: getThroughputJitter(),
      };
      const canClimb = measuredLoads >= 2 && cushion >= 1.7 * segmentDuration &&
        Date.now() - lastSwitchAt >= UPGRADE_DWELL_MS;
      for (let i = canClimb ? maxLevel : Math.min(current, maxLevel); i >= 0; i--) {
        const level = levels[i];
        const budget = budgets.get(level.width);
        if (!budget || level.loadError || !fitsBudget(budget, state)) continue;
        batteryCeiling = forecastLevel = i;
        validUntil = Date.now() + 2200;
        decisionReason = i < current ? "Upcoming burst exceeds buffer" :
          i > current ? "Upcoming segments fit buffer" : "Upcoming downloads covered";
        // Let the controller decide on the next automatic fragment. Do not
        // force a level, interrupt the current download, or clear the buffer.
        return;
      }
      // If even the lowest rung misses a deadline, do not promote on a
      // previously full buffer. Retain the engine's emergency abandonment.
      if (measured > 0 && levels.every(level => !level.loadError)) {
        batteryCeiling = 0;
        decisionReason = "Upcoming downloads exceed available buffer";
        return;
      }
    }
    if (fpsDropNoted && current > 0 && Date.now() - lastSwitchAt >= UPGRADE_DWELL_MS) {
      decision = { action: "downgrade", targetLevel: Math.min(current - 1, decision.targetLevel) };
      decisionReason = "Decoder dropping frames";
    } else if (decision.action === "downgrade") {
      decisionReason = "Low buffer";
    } else if (growing && cushion >= 1.7 * segmentDuration && measuredLoads >= 2) {
      const floor = Math.min(bps, ...throughputSamples.slice(-2).map(v => v / speed));
      for (let i = maxLevel; i > current; i--) {
        const peak = levels[i].maxBitrate || levels[i].bitrate;
        if (peak > 0 && floor >= 1.4 * peak) {
          decision = { action: "upgrade", targetLevel: i };
          break;
        }
      }
    }
    if (decision.action === "hold") return;
    const target = levels[decision.targetLevel];
    if (!target) return;
    if (decision.action === "upgrade") {
      decisionReason = "Checking sustained throughput";
      if (fpsDropNoted || Date.now() - lastSwitchAt < UPGRADE_DWELL_MS) return;
      const peak = target.maxBitrate || target.bitrate;
      const plan = hls.nextAutoLevel;
      if (plan >= 0 && plan < current) return;
      const reserve = getDynamicUpgradeHeadroom(fwd, segmentDuration) - 1;
      const required = Math.max(peak * (0.8 + reserve), (target.averageBitrate || peak) * (1.15 + reserve));
      const waitMs = Math.max(0, hls.ttfbEstimate || 0);
      const usable = Math.max(0, 1 - waitMs * speed / (1000 * segmentDuration));
      if (!(bps * usable > required)) return;
      decisionReason = "Buffer and bandwidth support upgrade";
    } else {
      // A nearly complete first segment on a fast link is ordinary startup.
      if (!fpsDropNoted && fragmentsBufferedCount === 1 && fwd > 0 && bps > levels[current]?.bitrate * 1.2) return;
    }
    lastSwitchAt = Date.now();
    const planned = hls.nextAutoLevel;
    batteryCeiling = decision.targetLevel;
    // An emergency estimate can fall faster than the battery drains.
    // Never raise a pending deeper downshift in response to a low buffer.
    hls.nextLoadLevel = decision.action === "downgrade" && planned >= 0 && planned < current
      ? Math.min(planned, decision.targetLevel)
      : decision.targetLevel;
  };

  const handle: PlaybackHandle = {
    engine: "hls.js",
    engineLabel,
    setQualityLevel(index: number) {
      clearForecast();
      batteryCeiling = Infinity;
      if (index < 0) {
        // Back to Auto: release any caps and let the controller decide.
        // -1 is hls.js's uncapped sentinel (Infinity does NOT fully
        // restore maxAutoLevel).
        pendingManualLevel = null;
        hls.autoLevelCapping = -1;
        hls.nextLevel = -1;
      } else {
        // Always set the manual lock, even if the chosen quality is playing.
        pendingManualLevel = index;
        if (hls.levels?.length) hls.nextLevel = Math.min(index, hls.levels.length - 1);
      }
    },
    getQualityLevel() {
      return hls.autoLevelEnabled ? -1 : (hls.nextLevel >= 0 ? hls.nextLevel : hls.currentLevel);
    },
    getLevels() {
      return toQualityLevels(
        hls.levels.map((level) => ({
          height: level.height,
          width: level.width,
          bitrate: level.bitrate,
          averageBitrate: level.averageBitrate,
          name: `${level.height ?? 0}p`,
        })),
      );
    },
    getSnapshot(): PlaybackSnapshot {
      const levels = hls.levels ?? [];
      const activeIndex = hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel;
      const active = activeIndex >= 0 ? levels[activeIndex] : undefined;
      const audio = hls.audioTracks?.[hls.audioTrack];
      // hls.js types level attrs as string | string[] — playlists carry
      // single values, so take the first when an array shows up.
      const attr = (key: string): string | null => first(active?.attrs?.[key]);
      const frameRateRaw = attr("FRAME-RATE");
      let maxAuto: number | null = null;
      try {
        const m = (hls as unknown as { maxAutoLevel?: number }).maxAutoLevel;
        if (typeof m === "number" && Number.isFinite(m)) maxAuto = m;
      } catch {
        // ignore
      }
      return {
        engine: "hls.js",
        engineLabel,
        playerVersion: PLAYER_ABR_VERSION,
        gitSha:
          typeof process !== "undefined" && process.env.NEXT_PUBLIC_GIT_SHA
            ? process.env.NEXT_PUBLIC_GIT_SHA
            : null,
        family,
        autoEnabled: hls.autoLevelEnabled,
        currentLevel: hls.currentLevel,
        nextAutoLevel: hls.nextAutoLevel,
        nextLoadLevel: typeof hls.nextLoadLevel === "number" ? hls.nextLoadLevel : null,
        loadLevel: hls.loadLevel,
        levels: handle.getLevels(),
        currentBitrate: active?.bitrate ?? null,
        playlistBitrate: active?.bitrate ?? null,
        fragmentBitrate,
        measuredBandwidth:
          typeof hls.bandwidthEstimate === "number" && hls.bandwidthEstimate > 0
            ? hls.bandwidthEstimate
            : estimateResourceBandwidthBps(),
        videoCodec: first(active?.videoCodec),
        audioCodec: first(active?.audioCodec) ?? audio?.name ?? null,
        audioTrack: audio ? `${audio.name || "Audio"}${audio.lang ? ` (${audio.lang})` : ""}` : null,
        frameRate: frameRateRaw !== null && frameRateRaw !== "" ? Number(frameRateRaw) : null,
        width: active?.width ?? video.videoWidth ?? null,
        height: active?.height ?? video.videoHeight ?? null,
        videoRange: attr("VIDEO-RANGE"),
        supplementalCodecs: attr("SUPPLEMENTAL-CODECS"),
        variantUri: first(active?.url) ?? manifestUrl,
        droppedFrames: lastDroppedFrames,
        decodedFrames: lastDecodedFrames,
        bandwidthEstimate:
          typeof hls.bandwidthEstimate === "number" && hls.bandwidthEstimate > 0
            ? Math.round(hls.bandwidthEstimate)
            : null,
        decisionReason: hls.autoLevelEnabled ? decisionReason : "Manual selection",
        ttfbEstimate:
          typeof (hls as unknown as { ttfbEstimate?: number }).ttfbEstimate === "number"
            ? Math.round((hls as unknown as { ttfbEstimate: number }).ttfbEstimate * 1000) / 1000
            : null,
        autoLevelCapping:
          typeof hls.autoLevelCapping === "number" ? hls.autoLevelCapping : null,
        maxAutoLevel: maxAuto,
        lastFragAgeMs: lastFragBufferedAt > 0 ? Date.now() - lastFragBufferedAt : null,
        fpsDropNoted,
        throughputJitter: Math.round(getThroughputJitter() * 1000) / 1000,
        dynamicHeadroom: Math.round(getDynamicUpgradeHeadroom(playableSeconds(video), getSegmentDuration()) * 100) / 100,
        segmentDuration: getSegmentDuration(),
      };
    },
    destroy() {
      // Idempotent: fatal paths and React cleanup both land here. Clearing
      // the interval and the handle registry inside (mirroring native)
      // means a second call is a no-op instead of a use-after-destroy.
      if (hlsDestroyed) return;
      hlsDestroyed = true;
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("seeking", clearForecast);
      video.removeEventListener("ratechange", clearForecast);
      globalThis.removeEventListener?.("online", onSeeked);
      try {
        if (unstickTimer) clearInterval(unstickTimer);
      } catch {
        // ignore
      }
      clearPlaybackHandle(video);
      delete (video as unknown as { _hls?: Hls })._hls;
      try {
        video.pause();
      } catch {
        // ignore
      }
      try {
        hls.stopLoad();
        hls.detachMedia();
      } catch {
        // ignore
      }
      try {
        hls.destroy();
      } catch {
        // hls.js destroy is not guaranteed safe twice; already guarded above
      }
    },
  };

  setPlaybackHandle(video, handle);
  // Register before attach: attachMedia fires MEDIA_ATTACHED synchronously in
  // hls.js, so registering after risks missing the only load trigger.
  hls.on(Hls.Events.MEDIA_ATTACHED, () => hls.loadSource(manifestUrl));
  hls.attachMedia(video);
  video.addEventListener("seeked", onSeeked);
  video.addEventListener("seeking", clearForecast);
  video.addEventListener("ratechange", clearForecast);
  globalThis.addEventListener?.("online", onSeeked);

  const selectDefaultAudioTrack = () => {
    if (!hls.audioTracks || hls.audioTracks.length === 0) return;
    // Prefer Stereo (2 channels) by default to guarantee clean dialogue
    // intelligibility and avoid 5.1 downmixing center channel attenuation on mobile/stereo setups.
    const stereoIdx = hls.audioTracks.findIndex(
      (t) => (t as unknown as { channels?: number }).channels === 2 || /stereo|2\s*ch/i.test(t.name || ""),
    );
    const defaultIdx = stereoIdx >= 0
      ? stereoIdx
      : hls.audioTracks.findIndex(
          (t) => t.default || (t as unknown as { autoselect?: boolean }).autoselect,
        );
    const targetIdx = defaultIdx >= 0 ? defaultIdx : 0;
    if (hls.audioTrack !== targetIdx) {
      hls.audioTrack = targetIdx;
    }
  };

  hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, selectDefaultAudioTrack);

  hls.on(Hls.Events.MANIFEST_PARSED, () => {
    batteryCeiling = Infinity;
    selectDefaultAudioTrack();
    // Dedupe guarantee: even if a combined master ever arrives here with
    // a family selected, strip foreign-codec levels so the ladder can
    // never show two rows per quality.
    if (family) {
      const remover = (hls as unknown as { removeLevel?: (index: number) => void }).removeLevel;
      if (typeof remover === "function") {
        for (let i = hls.levels.length - 1; i >= 0; i -= 1) {
          if (rejected.has(hls.levels[i]?.width) || !matchesFamily(family, hls.levels[i]?.videoCodec, (hls.levels[i] as unknown as { videoRange?: string })?.videoRange)) {
            try {
              remover.call(hls, i);
            } catch {
              // keep the level rather than break playback
            }
          }
        }
      }
    }
    emitEngine(video, engineLabel);
    // Re-clamp the ABR cap: removeLevel() above can leave a pre-filter cap
    // pointing past levels.length-1, pinning findBestLevel on undefined
    // rungs until something else rewrites it. Crucially, -1 means UNCAPPED
    // in hls.js — clamping it to 0 would pin every attach to rung 0 with
    // no self-release path, so only finite non-negative caps are touched.
    try {
      const cap = hls.autoLevelCapping;
      if (typeof cap === "number" && Number.isFinite(cap) && cap >= 0 && hls.levels.length > 0) {
        hls.autoLevelCapping = Math.max(0, Math.min(cap, hls.levels.length - 1));
      }
    } catch {
      // keep playback over cap hygiene
    }
    emitLevels(video, handle.getLevels(), family);
    // If a manual quality lock was requested before manifest was parsed, engage it directly.
    if (pendingManualLevel !== null) {
      const clamped = Math.max(0, Math.min(pendingManualLevel, hls.levels.length - 1));
      hls.startLevel = clamped;
      hls.nextLevel = clamped;
    } else {
      // Stay in Auto: -1 lets the ABR controller pick the start rung from the bandwidth estimate.
      // A probed start rung pins the initial fragments — auto stays on.
      const byWidth = startWidth && hls.levels.findIndex(level => level.width === startWidth);
      if (byWidth != null && byWidth >= 0) {
        hls.startLevel = byWidth;
      } else if (startLevel >= 0 && startLevel < hls.levels.length) {
        hls.startLevel = startLevel;
      } else {
        hls.startLevel = -1;
      }
    }
  });

  hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
    const level = hls.levels[data.level];
    lastSwitchAt = Date.now();
    if (level) {
      emitLevelSwitched(video, {
        height: level.height,
        width: level.width,
        bitrate: level.bitrate,
        levelIndex: data.level,
        auto: hls.autoLevelEnabled,
      });
    }
  });

  // Decoder-health telemetry is gathered in the 2s monitor below; the FPS_DROP
  // event itself carries no information the dropped-frame ratio doesn't, so
  // it is intentionally not subscribed (one measurement path, no duplicates).

  const observeBuffered = (data: FragBufferedData) => {
    // Audio and init requests are too small to describe video throughput.
    if ((data.frag?.type && data.frag.type !== "main") || data.frag?.sn === "initSegment") return;
    errorStreak = 0;
    fragmentsBufferedCount += 1;
    lastFragBufferedAt = Date.now();
    const duration = data.frag?.duration;
    const total = data.stats?.total;
    if (duration && duration > 0 && total && total > 0) {
      fragmentBitrate = (total * 8) / duration;
    }

    const buffer = playableSeconds(video);
    growing = lastBuffer > 0 && buffer > lastBuffer;
    lastBuffer = buffer;
    // Include response latency in fast promotions. Ignore near-instant cache hits.
    const loading = data.stats?.loading;
    const ms = loading ? loading.end - loading.start : 0;
    const throughputBps =
      typeof data.stats?.bwEstimate === "number" && data.stats.bwEstimate > 0
        ? data.stats.bwEstimate
        : (typeof hls.bandwidthEstimate === "number" && hls.bandwidthEstimate > 0
            ? hls.bandwidthEstimate
            : 0);
    if (total && ms >= 20) {
      measuredLoads++;
      recordThroughputSample(total * 8000 / ms);
    } else {
      measuredLoads = 0;
      growing = false;
      if (!loading && throughputBps > 0) recordThroughputSample(throughputBps);
    }
    if (typeof hls.bandwidthEstimate === "number" && hls.bandwidthEstimate > 0) {
      saveRecentBandwidth(hls.bandwidthEstimate);
    }
    enforceBbaTarget();
  };
  hls.on(Hls.Events.FRAG_BUFFERED, (_event, data) => {
    if (data !== earlySample && !data.stats?.aborted) observeBuffered(data);
    earlySample = null;
  });

  // Decoder health also gates promotions on devices that cannot sustain 4K.
  // With a fat buffer, HLS.js idles and halts fragment fetching until buffer drops.
  const unstickTimer: ReturnType<typeof setInterval> | null =
    typeof setInterval === "function"
      ? setInterval(() => {
          try {
            // 1. Record real decoder health
            if (
              typeof video.getVideoPlaybackQuality === "function" &&
              !video.paused &&
              !video.seeking
            ) {
              try {
                const q = video.getVideoPlaybackQuality();
                const now = performance.now();
                if (lastFpsCheckAt > 0 && q.totalVideoFrames > lastDecodedFrames) {
                  const deltaDecoded = q.totalVideoFrames - lastDecodedFrames;
                  const deltaDropped = q.droppedVideoFrames - lastDroppedFrames;
                  const deltaSec = (now - lastFpsCheckAt) / 1000;
                  if (deltaSec >= 1.5 && deltaDecoded > 25) {
                    const dropRatio = deltaDropped / deltaDecoded;
                    if (dropRatio > 0.1) {
                      badIntervals++;
                      if (badIntervals >= 2) fpsDropNoted = true;
                    } else {
                      badIntervals = 0;
                      if (dropRatio < 0.03) fpsDropNoted = false;
                    }
                  }
                }
                lastDecodedFrames = q.totalVideoFrames;
                lastDroppedFrames = q.droppedVideoFrames;
                lastFpsCheckAt = now;
              } catch {
                // ignore
              }
            }

            // Check for starvation while the next fragment is in flight.
            if (!video.paused) {
              enforceBbaTarget();
            }
          } catch {
            // telemetry only — never break playback
          }
        }, 2000)
      : null;

  hls.on(Hls.Events.ERROR, (_event, data) => {
    clearForecast();
    if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
      measuredLoads = 0;
      throughputSamples.length = 0;
    }
    const httpStatus =
      data.response?.code ??
      (data.context as unknown as { xhr?: { status?: number } })?.xhr?.status ??
      (data.networkDetails as unknown as { status?: number })?.status;

    if (httpStatus === 401) {
      console.warn("[Playback] HTTP 401 Unauthorized encountered. Terminating playback.");
      handle.destroy();
      video.dispatchEvent(new CustomEvent("playback-auth-expired"));
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("hafflix-auth-expired"));
      }
      return;
    }

    if (!data.fatal) return;
    errorStreak += 1;
    if (errorStreak > 6) {
      // Bounded: stop hammering a dead stream and surface the failure.
      // Route through handle.destroy() so _hls/handle refs don't dangle
      // at a destroyed engine (use-after-destroy reads drove dead-handle
      // quality calls after fatals).
      handle.destroy();
      video.dispatchEvent(new CustomEvent("playback-fatal"));
      return;
    }
    switch (data.type) {
      case Hls.ErrorTypes.NETWORK_ERROR:
        // Respect hls.js backoff: startLoad() unconditionally stomps the
        // controller's FRAG_LOADING_WAITING_RETRY wait into a retry storm.
        // Only force-load when the error wasn't auto-resolved.
        if (!data.details || data.errorAction == null || data.errorAction.resolved !== true) {
          hls.startLoad();
        }
        break;
      case Hls.ErrorTypes.MEDIA_ERROR: {
        // Full detach/attach is for decode failures, not stall loops:
        // BUFFER_STALLED / SEEK_OVER_HOLE / APPEND_ERROR fatals reset the
        // whole pipeline (manifest+init+segments over the slow link) and a
        // persistent stall becomes a reset loop that reads as frozen.
        const detail = String(data.details ?? "");
        const isStallLoop =
          detail.includes("bufferStalledError") ||
          detail.includes("bufferSeekOverHole") ||
          detail.includes("bufferAppendError");
        if (!isStallLoop) {
          hls.recoverMediaError();
        } else {
          // A fatal stall loop never self-heals: surface playback-fatal so
          // family-fallback and UI react instead of freezing silently.
          handle.destroy();
          video.dispatchEvent(new CustomEvent("playback-fatal"));
        }
        break;
      }
      default:
        handle.destroy();
        video.dispatchEvent(new CustomEvent("playback-fatal"));
        break;
    }
  });

  return () => handle.destroy();
}

function attachNativeHls(
  video: HTMLVideoElement,
  manifestUrl: string,
  family: MediaFamily | null,
  seedVariants: ParsedVariant[],
  startIndex: number,
): () => void {
  let variants: ParsedVariant[] = seedVariants;
  let selectedIndex = -1;
  let destroyed = false;
  let lastEmittedHeight = 0;
  let fpsDropNoted = false;
  let lastDecodedFrames = 0;
  let lastDroppedFrames = 0;
  let lastFpsCheckAt = 0;
  let sustainedDropPeriods = 0;
  const nativeThroughputSamples: number[] = [];
  const MAX_THROUGHPUT_SAMPLES = 8;
  const engineLabel = family
    ? `Native HLS ABR · ${family}`
    : "Native HLS ABR";

  const recordThroughputSample = (bps: number) => {
    if (!bps || bps <= 0 || !Number.isFinite(bps)) return;
    nativeThroughputSamples.push(bps);
    if (nativeThroughputSamples.length > MAX_THROUGHPUT_SAMPLES) {
      nativeThroughputSamples.shift();
    }
  };

  const getThroughputJitter = (): number => {
    const perfSamples = getRecentResourceSegmentSamples();
    if (perfSamples.length >= 3) {
      return calculateThroughputJitter(perfSamples);
    }
    if (nativeThroughputSamples.length >= 3) {
      return calculateThroughputJitter(nativeThroughputSamples);
    }
    return 0.15;
  };

  // On native HLS the browser selects fragments. Where WebKit exposes
  // a peak-rate hint, limit it temporarily during buffer depletion.
  const native = video as HTMLVideoElement & { webkitPreferredPeakBitRate?: number };
  let batteryLimit: number | null = null;
  let lastLimitChange = 0;
  let seekGraceUntil = 0;
  const applyPeakLimit = (index: number) => {
    if (typeof native.webkitPreferredPeakBitRate !== "number") return;
    const rung = variants[index];
    const higher = variants[index + 1];
    native.webkitPreferredPeakBitRate = rung && higher
      ? Math.min(Math.ceil(rung.bandwidth * 1.05), higher.bandwidth - 1)
      : 0;
  };
  const resetAfterSeek = () => {
    seekGraceUntil = Date.now() + 2500;
    if (batteryLimit !== null) {
      batteryLimit = null;
      applyPeakLimit(-1);
    }
  };
  const steerNativeBattery = (measured: number | null) => {
    if (typeof native.webkitPreferredPeakBitRate !== "number" || variants.length < 2 ||
        selectedIndex >= 0 || video.paused || video.seeking || video.ended ||
        Date.now() < seekGraceUntil || video.currentTime <= 0 || video.videoWidth <= 0) return;
    const actual = matchVariant(variants, video.videoWidth, video.videoHeight);
    if (!actual) return;
    const fwd = playableSeconds(video);
    if (bufferedToEnd(video, fwd)) return;
    const maxLevel = variants.length - 1;
    const current = variants.indexOf(actual);
    const speed = Math.max(1, Math.abs(video.playbackRate || 1));
    const safeAt = (index: number) => {
      const budget = variants[index]?.budget;
      return budget && measured && fitsBudget(budget, {
        at: video.currentTime, buffer: fwd, speed, bps: measured,
        latency: 0.15, jitter: getThroughputJitter(),
      });
    };
    if (batteryLimit !== null && !fpsDropNoted && fwd / speed >= 12 &&
        measured && (safeAt(maxLevel) || measured / speed > variants[maxLevel].bandwidth * 1.4)) {
      batteryLimit = null;
      lastLimitChange = Date.now();
      applyPeakLimit(-1);
      return;
    }
    const decision = evaluateBbaTransition({
      forwardBufferSeconds: fwd / speed,
      currentLevel: fwd / speed < 6 ? current : batteryLimit ?? current,
      maxLevel,
    });
    if (decision.action === "hold") return;
    const target = decision.targetLevel;
    if (decision.action === "upgrade") {
      // With no active cap the browser already has access to every rung.
      if (batteryLimit === null || fpsDropNoted || Date.now() - lastLimitChange < UPGRADE_DWELL_MS) return;
      if (measured && (variants[target].budget ? !safeAt(target) :
          sustainableIndex(variants, measured / speed) < target)) return;
    } else {
      if (!fpsDropNoted && fwd / speed >= 3 && safeAt(current)) return;
      // Wait for the requested switch before stepping down again.
      if (batteryLimit !== null && target >= batteryLimit) return;
      if (video.currentTime < 2.5 && fwd > 0) return;
    }
    batteryLimit = target < maxLevel ? target : null;
    lastLimitChange = Date.now();
    applyPeakLimit(target);
  };

  const runNativeAbrTick = () => {
    if (destroyed) return;

    // 1. Telemetry / Level match & levelSwitched emission
    if (video.videoWidth > 0 && video.videoHeight > 0 && variants.length > 0) {
      const matched = matchVariant(variants, video.videoWidth, video.videoHeight);
      if (matched) {
        const matchedIdx = variants.indexOf(matched);
        if (video.videoHeight !== lastEmittedHeight) {
          lastEmittedHeight = video.videoHeight;
          emitLevelSwitched(video, {
            height: matched.height ?? video.videoHeight,
            width: matched.width ?? video.videoWidth,
            bitrate: matched.averageBandwidth ?? matched.bandwidth,
            levelIndex: matchedIdx,
            auto: selectedIndex === -1,
          });
        }
      }
    }

    // Native HLS owns adaptation. Track frame drops over full intervals
    // even when progress and timeupdate arrive multiple times a second.
    if (!video.paused && !video.seeking && typeof video.getVideoPlaybackQuality === "function") {
      const now = performance.now();
      if (!lastFpsCheckAt || now - lastFpsCheckAt >= 1500) {
        const q = video.getVideoPlaybackQuality();
        const decoded = q.totalVideoFrames - lastDecodedFrames;
        if (lastFpsCheckAt && decoded > 25) {
          const ratio = (q.droppedVideoFrames - lastDroppedFrames) / decoded;
          if (ratio > 0.15) sustainedDropPeriods++;
          else if (ratio < 0.03) sustainedDropPeriods = 0;
          fpsDropNoted = sustainedDropPeriods >= 2;
        }
        lastDecodedFrames = q.totalVideoFrames;
        lastDroppedFrames = q.droppedVideoFrames;
        lastFpsCheckAt = now;
      }
    }

    const measured = estimateResourceBandwidthBps();
    if (measured) recordThroughputSample(measured);
    steerNativeBattery(measured);
  };

  const loadVariants = (attempt: number) => {
    if (destroyed) return;
    // Seed variants were parsed up front; only re-fetch when empty.
    if (variants.length > 0) {
      emitLevels(video, handle.getLevels(), family);
      runNativeAbrTick();
      return;
    }
    const giveUp = () => {
      if (!destroyed && variants.length === 0) {
        video.dispatchEvent(new CustomEvent("playback-fatal"));
      }
    };
    void fetchWithTimeout(manifestUrl, { cache: "no-store" }, MANIFEST_TIMEOUT_MS)
      .then((response) => (response.ok ? response.text() : ""))
      .then((text) => {
        if (destroyed || !text) {
          if (!destroyed && attempt < 2) later(() => loadVariants(attempt + 1), 2000);
          else if (!destroyed) giveUp();
          return;
        }
        variants = parseMasterPlaylist(text, manifestUrl);
        if (family) {
          const filtered = variants.filter((v) => matchesFamily(family, v.codecs ?? undefined, v.videoRange));
          if (filtered.length > 0) variants = filtered;
        }
        emitLevels(video, handle.getLevels(), family);
        runNativeAbrTick();
      })
      .catch(() => {
        if (!destroyed && attempt < 2) later(() => loadVariants(attempt + 1), 2000);
        else if (!destroyed) giveUp();
      });
  };

  const onNativeError = () => {
    if (!destroyed) {
      video.dispatchEvent(new CustomEvent("playback-fatal"));
    }
  };

  let lastTickAt = 0;
  const onThrottledTick = () => {
    const now = Date.now();
    if (now - lastTickAt >= 800) {
      lastTickAt = now;
      runNativeAbrTick();
    }
  };

  const handle: PlaybackHandle = {
    engine: "native",
    supportsManualQuality: typeof native.webkitPreferredPeakBitRate === "number",
    engineLabel,
    setQualityLevel(index: number) {
      selectedIndex = typeof native.webkitPreferredPeakBitRate === "number" ? index : -1;
      lastEmittedHeight = 0;
      batteryLimit = null;
      applyPeakLimit(index);
    },
    getQualityLevel() {
      return selectedIndex;
    },
    getLevels() {
      return toQualityLevels(
        variants.map((variant) => ({
          height: variant.height,
          width: variant.width,
          bitrate: variant.bandwidth,
          averageBitrate: variant.averageBandwidth,
          name: variant.name,
        })),
      );
    },
    getSnapshot(): PlaybackSnapshot {
      const matched = matchVariant(variants, video.videoWidth, video.videoHeight);
      const codecs = matched?.codecs?.split(",") ?? [];
      const levels = handle.getLevels();
      const loadIdx = matched ? variants.indexOf(matched) : Math.max(0, startIndex);
      const auto = selectedIndex < 0;

      // Extract active audio track name from video.audioTracks if available
      const audioTracks = (video as unknown as {
        audioTracks?: Array<{ label?: string; language?: string; enabled?: boolean }>;
      }).audioTracks;
      const activeAudio = audioTracks
        ? Array.from(audioTracks).find((t) => t.enabled)
        : null;
      const audioTrackName = activeAudio
        ? `${activeAudio.label || "Audio"}${activeAudio.language ? ` (${activeAudio.language})` : ""}`
        : null;

      const segBitrate = getLastSegmentBitrate();
      const segAge = getLastSegmentAgeMs();
      const resourceBw = estimateResourceBandwidthBps();
      const measuredBw = segBitrate ?? resourceBw;

      const jitter = getThroughputJitter();
      const fwd = playableSeconds(video);
      const segDur = 6.0;
      const dynamicHeadroom = calculateDynamicUpgradeHeadroom(jitter, fwd, segDur);

      const maxAuto = variants.length > 0 ? variants.length - 1 : null;

      const nextLevel = auto ? batteryLimit ?? loadIdx : selectedIndex;

      return {
        engine: "native",
        engineLabel,
        playerVersion: PLAYER_ABR_VERSION,
        gitSha:
          typeof process !== "undefined" && process.env.NEXT_PUBLIC_GIT_SHA
            ? process.env.NEXT_PUBLIC_GIT_SHA
            : null,
        family,
        autoEnabled: auto,
        currentLevel: matched ? loadIdx : -1,
        requestedLevel: selectedIndex,
        nextAutoLevel: nextLevel,
        nextLoadLevel: nextLevel,
        loadLevel: loadIdx,
        levels,
        currentBitrate: matched ? matched.averageBandwidth ?? matched.bandwidth : null,
        playlistBitrate: matched?.bandwidth ?? null,
        fragmentBitrate: null,
        measuredBandwidth: resourceBw ?? measuredBw,
        videoCodec: codecs[0]?.trim() ?? null,
        audioCodec: codecs[1]?.trim() ?? null,
        audioTrack: audioTrackName,
        frameRate: matched?.frameRate ?? null,
        width: video.videoWidth || null,
        height: video.videoHeight || null,
        videoRange: matched?.videoRange ?? null,
        supplementalCodecs: matched?.supplementalCodecs ?? null,
        variantUri: manifestUrl,
        droppedFrames: lastDroppedFrames,
        decodedFrames: lastDecodedFrames,
        bandwidthEstimate: measuredBw,
        ttfbEstimate: null,
        // Native steers an advisory bitrate ceiling, never rung caps: there
        // is no autoLevelCapping concept here, so report none (previously this
        // echoed a phantom cap whenever fpsDropNoted was set).
        autoLevelCapping: null,
        maxAutoLevel: maxAuto,
        lastFragAgeMs: segAge,
        fpsDropNoted,
        throughputJitter: Math.round(jitter * 1000) / 1000,
        dynamicHeadroom: Math.round(dynamicHeadroom * 100) / 100,
        segmentDuration: segDur,
      };
    },
    destroy() {
      destroyed = true;
      try {
        const v = video as unknown as { webkitPreferredPeakBitRate?: number };
        if (typeof v.webkitPreferredPeakBitRate !== "undefined") {
          v.webkitPreferredPeakBitRate = 0;
        }
      } catch {
        // ignore
      }
      video.pause();
      video.removeAttribute("src");
      video.load();
    },
  };

  setPlaybackHandle(video, handle);
  emitEngine(video, engineLabel);
  video.addEventListener("loadedmetadata", runNativeAbrTick);
  video.addEventListener("resize", runNativeAbrTick);
  video.addEventListener("timeupdate", onThrottledTick);
  video.addEventListener("progress", onThrottledTick);
  video.addEventListener("error", onNativeError);
  video.addEventListener("seeked", resetAfterSeek);

  // Keep the master attached for demuxed audio. Auto must release any
  // previous manual ceiling, including after an engine replacement.
  handle.setQualityLevel(-1);
  const resume = () => {
    if (!destroyed) void video.play().catch(() => undefined);
  };
  if (!video.paused) video.addEventListener("loadedmetadata", resume, { once: true });
  video.src = manifestUrl;
  video.load();
  loadVariants(0);

  return () => {
    video.removeEventListener("loadedmetadata", resume);
    video.removeEventListener("loadedmetadata", runNativeAbrTick);
    video.removeEventListener("resize", runNativeAbrTick);
    video.removeEventListener("timeupdate", onThrottledTick);
    video.removeEventListener("progress", onThrottledTick);
    video.removeEventListener("error", onNativeError);
    video.removeEventListener("seeked", resetAfterSeek);
    handle.destroy();
    clearPlaybackHandle(video);
  };
}

// Pre-play range probe: fetch the first 512KB of the lowest family rung's
// first segment and convert TTFB-excluded goodput to a start rung using
// the same headroom as probeStartIndex. Returns -1 when inconclusive
// (short read, no Range support, abort) so callers fall back unchanged.
const PROBE_RANGE_BYTES = 512 * 1024;
const PROBE_MIN_BYTES = 128 * 1024;
const PROBE_BUDGET_MS = 850;

async function probeFamilyStartIndex(
  seed: ParsedVariant[],
  manifestUrl: string,
  signal: AbortSignal,
  ticket?: string,
  capability?: BrowserCapability | null,
  onAuthExpired?: () => void,
): Promise<number> {
  if (seed.length === 0) return -1;
  // Seed variants arrive bandwidth-ascending: index 0 is the cheapest rung.
  const lowest = seed[0];
  const resolvedTicket =
    ticket ??
    (() => {
      try {
        const aid = assetIdFromManifest(manifestUrl);
        if (aid && typeof sessionStorage !== "undefined") {
          return sessionStorage.getItem(`hafflix_ticket_${aid}`) ?? undefined;
        }
      } catch {
        // ignore
      }
      return undefined;
    })();
  const authHeaders: Record<string, string> = resolvedTicket
    ? { Authorization: `Bearer ${resolvedTicket}`, "x-playback-ticket": resolvedTicket }
    : {};
  try {
    const base = new URL(manifestUrl, window.location.origin);
    const playlistUrl = new URL(lowest.uri, base).toString();
    if (new URL(playlistUrl).origin !== base.origin) return -1;
    const playlistRes = await fetch(playlistUrl, {
      cache: "no-store",
      credentials: "include",
      headers: authHeaders,
      signal,
    });
    if (playlistRes.status === 401) {
      // Single-bell auth: report up; the caller rings once and aborts.
      onAuthExpired?.();
      return -1;
    }
    if (!playlistRes.ok) return -1;
    const playlistText = await playlistRes.text();
    const segLine = playlistText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0 && !line.startsWith("#"));
    if (!segLine) return -1;
    const segUrl = new URL(segLine, playlistUrl).toString();
    if (new URL(segUrl).origin !== base.origin) return -1;
    const segRes = await fetch(segUrl, {
      cache: "no-store",
      credentials: "include",
      headers: {
        ...authHeaders,
        Range: `bytes=0-${PROBE_RANGE_BYTES - 1}`,
      },
      signal,
    });
    if (segRes.status === 401) {
      // Single-bell auth: report up; the caller rings once and aborts.
      onAuthExpired?.();
      return -1;
    }
    if (segRes.status !== 206) {
      await segRes.body?.cancel();
      return -1;
    }
    const reader = segRes.body?.getReader();
    if (!reader) return -1;
    let firstByteAt = 0;
    let firstBytes = 0;
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      const now = performance.now();
      if (value && value.length > 0) {
        if (!firstByteAt) { firstByteAt = now; firstBytes = value.length; }
        received += value.length;
      }
      if (done) break;
      if (received >= PROBE_RANGE_BYTES) {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        break;
      }
    }
    if (received < PROBE_MIN_BYTES || !firstByteAt) return -1;
    const seconds = (performance.now() - firstByteAt) / 1000;
    if (seconds < 0.02 || received <= firstBytes) return -1;
    const goodput = ((received - firstBytes) * 8) / seconds;
    if (goodput > 0 && Number.isFinite(goodput)) {
      saveRecentBandwidth(goodput);
    }
    return sustainableIndex(seed, goodput, capability);
  } catch {
    return -1;
  }
}

export async function attachHls(
  video: HTMLVideoElement,
  manifestUrl: string,
  capability: BrowserCapability,
  family: MediaFamily | null = null,
  ticket?: string,
  signal?: AbortSignal,
): Promise<() => void> {
  signal?.throwIfAborted();
  const resolvedTicket =
    ticket ??
    (() => {
      try {
        const aid = assetIdFromManifest(manifestUrl);
        if (aid && typeof sessionStorage !== "undefined") {
          return sessionStorage.getItem(`hafflix_ticket_${aid}`) ?? undefined;
        }
      } catch {
        // ignore
      }
      return undefined;
    })();

  // Probe the master BEFORE attaching so both engines open on the right
  // rung instead of the bottom one.
  let seed: ParsedVariant[] = [];
  let manifestText: string | undefined;
  // Single-bell auth: the first 401 anywhere below rings once and aborts the
  // attach — the probe and the engine must not 401 (and ring) again after it.
  let authFailed = false;
  const markAuthFailed = () => {
    authFailed = true;
  };
  try {
    const authHeaders: Record<string, string> = resolvedTicket
      ? { Authorization: `Bearer ${resolvedTicket}`, "x-playback-ticket": resolvedTicket }
      : {};
    const response = await fetchWithTimeout(
      manifestUrl,
      { cache: "no-store", credentials: "include", signal,
        headers: { ...authHeaders, Accept: "application/vnd.apple.mpegurl;vod-budget=1" } },
      MANIFEST_TIMEOUT_MS,
    );
    if (response.status === 401) {
      console.warn("[Playback] HTTP 401 Unauthorized fetching manifest. Triggering auth eviction.");
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("hafflix-auth-expired"));
      }
      video.dispatchEvent(new CustomEvent("playback-auth-expired"));
      markAuthFailed();
      throw new Error("Playback authentication expired (401)");
    }
    if (response.ok) {
      const text = await response.text();
      seed = parseMasterPlaylist(text, manifestUrl);
      if (seed.length) manifestText = text;
      if (family) {
        const filtered = seed.filter((v) => matchesFamily(family, v.codecs ?? undefined, v.videoRange));
        if (filtered.length > 0) seed = filtered;
      }
    }
  } catch (err) {
    seed = [];
    if (authFailed) {
      // Auth is already evicted above: attach nothing further (no second or
      // third 401 from the probe or the engine) and hand back a no-op
      // teardown so callers keep a valid cleanup handle.
      throw err;
    }
  }
  signal?.throwIfAborted();
  const useHlsJs = shouldUseHlsJs(capability, family);
  const aid = assetIdFromManifest(manifestUrl);
  const { rejected, verified } = await supportedRasters(seed, useHlsJs);
  const actualCapability = seed.some(v => v.width && v.width >= 3800 && verified.has(v.width))
    ? { ...capability, hevc4k: true, h2644k: true } : capability;
  signal?.throwIfAborted();
  if (seed.length && rejected.size && family) {
    const playable = seed.filter(v => !rejected.has(v.width ?? 0));
    if (!playable.length) throw Object.assign(new Error("No smooth rendition available"), {
      name: "UnsupportedRendition",
    });
    if (useHlsJs) seed = playable;
  }
  const startIndex = probeStartIndex(seed, aid, actualCapability);
  // Warm starts and single-rung titles need no extra playlist or segment
  // request. Bound cold remote probes to less than one second.
  let effectiveStart = startIndex;
  if (useHlsJs && seed.length > 1 && !isLocalOrigin() && !getRecentBandwidth() &&
      !(aid && (getProbedBandwidth(aid) || titleProbePending(aid)))) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const cancelProbe = () => controller.abort();
    signal?.addEventListener("abort", cancelProbe, { once: true });
    try {
      const probed = await Promise.race([
        probeFamilyStartIndex(seed, manifestUrl, controller.signal, resolvedTicket, actualCapability, markAuthFailed),
        new Promise<number>((resolve) =>
          { timer = setTimeout(() => resolve(-1), PROBE_BUDGET_MS); },
        ),
      ]);
      if (authFailed) {
        // Probe hit 401 after a good manifest (ticket died mid-attach):
        // ring the single bell here and attach nothing further, so neither
        // the engine nor hls.js rings it a second time.
        console.warn("[Playback] HTTP 401 during startup probe. Triggering auth eviction.");
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("hafflix-auth-expired"));
        }
        video.dispatchEvent(new CustomEvent("playback-auth-expired"));
        throw new Error("Playback authentication expired (401)");
      }
      if (probed >= 0) effectiveStart = probed;
    } catch (err) {
      if (authFailed) throw err;
      // fall back to the safe pick
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancelProbe);
      controller.abort();
    }
  }
  try {
    const { setStartIndex } = await import("./playbackHandle");
    setStartIndex(video, effectiveStart);
  } catch {
    // reporting only — attach must not fail on it
  }
  signal?.throwIfAborted();
  if (useHlsJs) {
    return attachHlsJs(video, manifestUrl, family, effectiveStart, resolvedTicket, manifestText, rejected, seed[effectiveStart]?.width ?? undefined, seed);
  }
  if (capability.nativeHls) {
    return attachNativeHls(video, manifestUrl, family, seed, effectiveStart);
  }
  throw new Error("This browser cannot play the verified HLS media family");
}
