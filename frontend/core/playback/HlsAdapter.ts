import Hls from "hls.js";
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
import { getProbedBandwidth, getRecentBandwidth, saveRecentBandwidth } from "../../lib/network-probe";
import { fetchWithTimeout } from "../../lib/api-client";
import { UP_BUFFER_S } from "./familySwitch";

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

function emitLevels(video: HTMLVideoElement, levels: QualityLevel[]): void {
  if (typeof video.dispatchEvent !== "function") return;
  video.dispatchEvent(new CustomEvent("hls-levels", { detail: { levels } }));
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
// Startup probe: pick the correct rung BEFORE first frame, so Auto never
// opens on the bottom rung and climbs embarrassingly.
// - Same-machine (localhost / .local): top rung, deterministically.
// - Otherwise: resource-timing + NetworkInformation prior → highest rung
//   with 1.4x headroom. No confident signal → -1 (engine auto decides).
// ---------------------------------------------------------------------------
function isLocalOrigin(): boolean {
  if (typeof window === "undefined" || !window.location) return false;
  const host = window.location.hostname;
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.endsWith(".lan") ||
    host.endsWith(".home.arpa")
  ) {
    return true;
  }
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const m172 = host.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (m172) {
    const oct = Number(m172[1]);
    if (oct >= 16 && oct <= 31) return true;
  }
  return false;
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
  if (isLocalOrigin()) return variants.length - 1;
  const prior = priorBandwidthBps(assetId);
  if (!prior || prior <= 0) {
    // Remote connection without prior probe or bandwidth evidence:
    // Start safely on baseline (index 0, 1080p) so fragment 0 loads immediately with zero spinner.
    // The BBA engine evaluates fragment 0's download speed and will promote fragment 1 directly to 4K.
    return 0;
  }
  let pick = 0;
  variants.forEach((variant, index) => {
    const bw = variant.averageBandwidth ?? variant.bandwidth;
    // No artificial 25% penalty! If prior connection speed meets variant bitrate, select it!
    if (bw > 0 && prior >= bw * 0.95) pick = index;
  });
  return pick;
}

export interface BbaEvaluationParams {
  forwardBufferSeconds: number;
  segmentDuration?: number;
  lastDownloadRatio: number;
  currentLevel: number;
  maxLevel: number;
}

export interface BbaEvaluationResult {
  action: "upgrade" | "downgrade" | "hold";
  targetLevel: number;
}

/**
 * Pure Buffer-Based Adaptation (BBA) Decision:
 * Driven by forward buffer occupancy and recent segment download drain rate (loadSec / segmentDuration),
 * eliminating artificial whole-movie throughput multiplier traps.
 */
export function evaluateBbaTransition({
  forwardBufferSeconds,
  segmentDuration = 6.0,
  lastDownloadRatio,
  currentLevel,
  maxLevel,
}: BbaEvaluationParams): BbaEvaluationResult {
  const segDur = Math.max(2.0, segmentDuration);

  // 1. Critical stall prevention:
  if (forwardBufferSeconds < Math.min(3.0, segDur * 0.5) && currentLevel > 0) {
    return { action: "downgrade", targetLevel: Math.max(0, currentLevel - 2) };
  }
  if (forwardBufferSeconds < segDur * 1.0 && currentLevel > 0) {
    return { action: "downgrade", targetLevel: currentLevel - 1 };
  }

  // 2. High buffer energy upgrades (pure BBA, zero throughput taxation):
  if (currentLevel < maxLevel) {
    // Saturated buffer: >= 2.5 segments and not draining (ratio < 1.10)
    if (forwardBufferSeconds >= segDur * 2.5 && lastDownloadRatio < 1.10) {
      return { action: "upgrade", targetLevel: currentLevel + 1 };
    }
    // Healthy buffer: >= 2.0 segments and downloading fast (ratio < 0.85)
    if (forwardBufferSeconds >= segDur * 2.0 && lastDownloadRatio < 0.85) {
      return { action: "upgrade", targetLevel: currentLevel + 1 };
    }
  }

  return { action: "hold", targetLevel: currentLevel };
}
// - Downgrades apply immediately (stall prevention first).
// - Upgrades require a dwell interval since the last switch plus a healthy
//   forward buffer, enforced via autoLevelCapping so hls.js auto cannot
//   flap between adjacent rungs.
// ---------------------------------------------------------------------------
const UPGRADE_DWELL_MS = 8000;
const UPGRADE_MIN_BUFFER_S = 8;
const UPGRADE_HEADROOM = 1.4;
const DOWNGRADE_BUFFER_S = 6;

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

/**
 * Pipeline-aware dynamic upgrade headroom (Pure Buffer Energy / BBA):
 * Eliminates jitter inflation completely (tunnels/relays always have jitter).
 * Headroom scales strictly with forward buffer cushion:
 * - Saturated buffer (>= 3 segments, e.g. >= 18s on 6s grid): 1.00x headroom (zero penalty)
 * - Healthy buffer (2 - 3 segments): 1.05x headroom
 * - Conservative/thin buffer (< 2 segments): 1.20x headroom
 */
export function calculateDynamicUpgradeHeadroom(
  _jitter: number,
  fwdSeconds: number,
  segmentDuration: number = 6.0,
): number {
  const segmentCount = fwdSeconds / Math.max(2.0, segmentDuration);
  if (segmentCount >= 3.0) {
    return 1.00;
  } else if (segmentCount >= 2.0) {
    return 1.05;
  }
  return 1.20;
}

function attachHlsJs(
  video: HTMLVideoElement,
  manifestUrl: string,
  family: MediaFamily | null,
  startLevel: number,
  ticket?: string,
): () => void {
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

  const hls = new Hls({
    enableWorker: true,
    lowLatencyMode: false,
    capLevelToPlayerSize: false,
    capLevelOnFPSDrop: false,
    startLevel: -1,
    xhrSetup: (xhr) => {
      xhr.withCredentials = true;
      if (resolvedTicket) {
        xhr.setRequestHeader("Authorization", `Bearer ${resolvedTicket}`);
        xhr.setRequestHeader("x-playback-ticket", resolvedTicket);
      }
    },
    // Start optimistic using persistent bandwidth memory or capable default
    abrEwmaDefaultEstimate: (() => {
      const recent = getRecentBandwidth();
      if (recent && recent > 0) return Math.min(200_000_000, Math.max(35_000_000, recent));
      if (isLocalOrigin()) return 60_000_000;
      return 45_000_000;
    })(),
    abrEwmaDefaultEstimateMax: 200_000_000,
    abrEwmaFastVoD: 4,
    abrEwmaSlowVoD: 8,
    abrBandWidthFactor: 0.95,
    abrBandWidthUpFactor: 0.98,
    maxStarvationDelay: 4,
    maxLoadingDelay: 4,
    // Disable prefetching during startup to eliminate in-flight fragment aborts
    startFragPrefetch: false,
    backBufferLength: 20,
    maxBufferLength: 60,
    maxMaxBufferLength: 120,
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
  let lastLevel = -1;
  let fragmentsBufferedCount = 0;
  let pendingManualLevel: number | null = null;
  let lastFragBufferedAt = 0;
  let fpsDropNoted = false;
  let fpsDropAt = 0;
  let lastDecodedFrames = 0;
  let lastDroppedFrames = 0;
  let lastFpsCheckAt = 0;
  let sustainedDropPeriods = 0;

  // Sliding window of throughput samples for jitter / variance estimation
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

  // Sliding window of segment download drain rate (BBA):
  // ratio = downloadExecutionDurationSec / segmentPlayoutDurationSec
  let lastDownloadRatio = 0.5;
  const recentDownloadRatios: number[] = [];
  const MAX_RATIO_SAMPLES = 6;

  const recordDownloadRatio = (ratio: number) => {
    if (!Number.isFinite(ratio) || ratio <= 0) return;
    lastDownloadRatio = ratio;
    recentDownloadRatios.push(ratio);
    if (recentDownloadRatios.length > MAX_RATIO_SAMPLES) {
      recentDownloadRatios.shift();
    }
  };

  const getRecentAverageDownloadRatio = (): number => {
    if (recentDownloadRatios.length === 0) return lastDownloadRatio;
    return recentDownloadRatios.reduce((a, b) => a + b, 0) / recentDownloadRatios.length;
  };

  /**
   * Pipeline-aware segment duration.
   * Hafflix pipeline encodes on a standard 6.0s (or 6.006s) CMAF grid.
   */
  const getSegmentDuration = (): number => {
    const cur = hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel;
    const level = hls.levels?.[cur];
    const target = level?.details?.targetduration;
    if (typeof target === "number" && target > 0) return target;
    return 6.0;
  };

  const getDynamicUpgradeHeadroom = (fwdSeconds: number, segmentDuration: number): number => {
    return calculateDynamicUpgradeHeadroom(getThroughputJitter(), fwdSeconds, segmentDuration);
  };

  const engineLabel = family ? `HLS.js ABR · ${family}` : "HLS.js ABR";

  const forwardBuffer = (): number => {
    const ct = video.currentTime;
    for (let i = 0; i < video.buffered.length; i += 1) {
      if (video.buffered.start(i) <= ct && video.buffered.end(i) >= ct) {
        return video.buffered.end(i) - ct;
      }
    }
    return 0;
  };

  // Buffer-only: thin buffer steps down now, no throughput readings, no
  // streaks. One step per dwell: firing on every FRAG_BUFFERED while thin
  // would walk to the bottom in successive fragments and fight the
  // upgrade-dwell cap logic below.
  let lastForceDowngradeAt = 0;
  const maybeForceDowngrade = () => {
    if (!hls.autoLevelEnabled) return;
    const levels = hls.levels ?? [];
    if (levels.length < 2) return;
    const current = hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel;
    if (current <= 0) return;
    const fwd = forwardBuffer();
    const segDur = getSegmentDuration();
    // Emergency fast-step: if forward buffer is critically thin (<3s or <0.5 segDur),
    // shorten dwell from 8s to 2s to prevent playback stall
    const isEmergency = fwd < Math.min(3.0, segDur * 0.5);
    const dwell = isEmergency ? 2000 : UPGRADE_DWELL_MS;
    if (Date.now() - lastForceDowngradeAt < dwell) return;
    // Buffer drop (< 1.0 segment cushion) or severe drain rate (< 1.5 segments and ratio > 1.25)
    if (fwd < segDur * 1.0 || (fwd < segDur * 1.5 && lastDownloadRatio > 1.25)) {
      lastForceDowngradeAt = Date.now();
      hls.nextAutoLevel = current - 1;
    }
  };

  const handle: PlaybackHandle = {
    engine: "hls.js",
    engineLabel,
    setQualityLevel(index: number) {
      if (index < 0) {
        // Back to Auto: release any caps and let the controller decide.
        // -1 is hls.js's uncapped sentinel (Infinity does NOT fully
        // restore maxAutoLevel).
        pendingManualLevel = null;
        hls.autoLevelCapping = -1;
        hls.nextLevel = -1;
        hls.currentLevel = -1;
      } else {
        pendingManualLevel = index;
        const maxLevel = (hls.levels && hls.levels.length > 0) ? hls.levels.length - 1 : index;
        const clamped = Math.max(0, Math.min(index, maxLevel));
        // Approved UX (2026-10): manual picks jump NOW with a brief spin,
        // never silently queue behind 30s of buffer. currentLevel fires
        // immediateLevelSwitch (abort + flush + refetch at new rung).
        // Same-rung picks are no-ops (no LEVEL_SWITCHED will fire).
        try {
          const cur = hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel;
          if (cur === clamped) return;
        } catch {
          // fall through to switch attempt
        }
        try {
          hls.nextLevel = clamped;
          // Smooth transition: flush future buffer beyond playhead + 3.0s so the new rung
          // loads immediately, without dumping the playhead cushion (which causes stalls/spins)
          if (forwardBuffer() > 4.0) {
            hls.trigger(Hls.Events.BUFFER_FLUSHING, {
              startOffset: video.currentTime + 3.0,
              endOffset: Number.POSITIVE_INFINITY,
              type: "video",
            });
          }
        } catch {
          // ignore
        }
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
        droppedFrames: null,
        decodedFrames: null,
        bandwidthEstimate:
          typeof hls.bandwidthEstimate === "number" && hls.bandwidthEstimate > 0
            ? Math.round(hls.bandwidthEstimate)
            : null,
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
        dynamicHeadroom: Math.round(getDynamicUpgradeHeadroom(forwardBuffer(), getSegmentDuration()) * 100) / 100,
        segmentDuration: getSegmentDuration(),
      };
    },
    destroy() {
      delete (video as unknown as { _hls?: Hls })._hls;
      try {
        hls.stopLoad();
        hls.detachMedia();
      } catch {
        // ignore
      }
      hls.destroy();
    },
  };

  setPlaybackHandle(video, handle);
  hls.attachMedia(video);
  hls.on(Hls.Events.MEDIA_ATTACHED, () => hls.loadSource(manifestUrl));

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
    selectDefaultAudioTrack();
    // Dedupe guarantee: even if a combined master ever arrives here with
    // a family selected, strip foreign-codec levels so the ladder can
    // never show two rows per quality.
    if (family) {
      const remover = (hls as unknown as { removeLevel?: (index: number) => void }).removeLevel;
      if (typeof remover === "function") {
        for (let i = hls.levels.length - 1; i >= 0; i -= 1) {
          if (!matchesFamily(family, hls.levels[i]?.videoCodec, (hls.levels[i] as unknown as { videoRange?: string })?.videoRange)) {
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
    emitLevels(video, handle.getLevels());
    // If a manual quality lock was requested before manifest was parsed, engage it directly.
    if (pendingManualLevel !== null) {
      const clamped = Math.max(0, Math.min(pendingManualLevel, hls.levels.length - 1));
      hls.startLevel = clamped;
      hls.nextLevel = clamped;
    } else {
      // Stay in Auto: -1 lets the ABR controller pick the start rung from the bandwidth estimate.
      // A probed start rung pins the initial fragments — auto stays on.
      if (startLevel >= 0 && startLevel < hls.levels.length) {
        hls.startLevel = startLevel;
      } else {
        hls.startLevel = -1;
      }
      hls.currentLevel = -1;
    }
  });

  hls.on(Hls.Events.LEVEL_SWITCHING, (_event, data) => {
    const now = Date.now();
    const target = data.level;
    if (!hls.autoLevelEnabled) {
      lastSwitchAt = now;
      lastLevel = target;
      return;
    }
    if (lastLevel >= 0 && target > lastLevel) {
      const sinceSwitch = now - lastSwitchAt;
      const buf = forwardBuffer();
      const segDur = getSegmentDuration();
      // Segment Duration Proportionality:
      // Require at least 1.5 segments forward buffer to climb
      const minBuffer = segDur * 1.5;
      // Buffer-Based Adaptation: healthy buffer (>= 2.0 segments) permits climb without dwell lock
      if (buf < minBuffer || (buf < segDur * 2.0 && sinceSwitch < UPGRADE_DWELL_MS)) {
        // Not patient enough — hold the current rung via the cap ONLY.
        hls.autoLevelCapping = lastLevel;
        later(() => {
          hls.autoLevelCapping = -1;
        }, Math.max(1500, UPGRADE_DWELL_MS - sinceSwitch));
      }
    }
    lastSwitchAt = now;
    lastLevel = target;
  });

  hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
    const level = hls.levels[data.level];
    lastSwitchAt = Date.now();
    lastLevel = data.level;
    // A real switch proves decode is healthy — release any FPS cap now,
    // not only on FRAG_BUFFERED (which starves when buffer is full).
    if (fpsDropNoted) {
      fpsDropNoted = false;
      try {
        hls.autoLevelCapping = -1;
      } catch {
        // keep playback over cap hygiene
      }
    }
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

  // Decoder Health & FPS Monitoring:
  // Instead of Hls.js's crude capLevelOnFPSDrop (which permanently clamps
  // autoLevelCapping on a single transient frame drop with no self-healing),
  // we monitor active playback decoding health and self-heal automatically
  // when playback is smooth.
  hls.on(Hls.Events.FPS_DROP, () => {
    fpsDropAt = Date.now();
  });

  hls.on(Hls.Events.FRAG_BUFFERED, (_event, data) => {
    fragmentsBufferedCount += 1;
    lastFragBufferedAt = Date.now();
    const duration = data.frag?.duration;
    const total = data.stats?.total;
    if (duration && duration > 0 && total && total > 0) {
      fragmentBitrate = (total * 8) / duration;
    }

    // Record segment download execution time and calculate drain rate (BBA):
    const loadStart = data.stats?.loading?.start;
    const loadEnd = data.stats?.loading?.end;
    if (
      duration &&
      duration > 0 &&
      typeof loadStart === "number" &&
      typeof loadEnd === "number" &&
      loadEnd > loadStart
    ) {
      const loadSec = (loadEnd - loadStart) / 1000;
      recordDownloadRatio(loadSec / duration);
    } else if (
      duration &&
      duration > 0 &&
      typeof data.stats?.bwEstimate === "number" &&
      data.stats.bwEstimate > 0 &&
      total &&
      total > 0
    ) {
      const loadSec = (total * 8) / data.stats.bwEstimate;
      recordDownloadRatio(loadSec / duration);
    }

    // Record throughput sample for jitter calculation (B):
    const throughputBps =
      typeof data.stats?.bwEstimate === "number" && data.stats.bwEstimate > 0
        ? data.stats.bwEstimate
        : (typeof hls.bandwidthEstimate === "number" && hls.bandwidthEstimate > 0
            ? hls.bandwidthEstimate
            : 0);
    if (throughputBps > 0) {
      recordThroughputSample(throughputBps);
    }
    if (typeof hls.bandwidthEstimate === "number" && hls.bandwidthEstimate > 0) {
      saveRecentBandwidth(hls.bandwidthEstimate);
    }
    const segDur = getSegmentDuration();
    if (forwardBuffer() > segDur * 1.5 && sustainedDropPeriods === 0) {
      if (fpsDropNoted || (typeof hls.autoLevelCapping === "number" && hls.autoLevelCapping >= 0)) {
        fpsDropNoted = false;
        try {
          hls.autoLevelCapping = -1;
        } catch {
          // keep playback over cap hygiene
        }
      }
    }
    maybeForceDowngrade();
  });

  // Self-Healing Decoder Monitor + Buffer-Full Upgrade Flusher:
  // With a fat buffer, HLS.js idles and halts fragment fetching until buffer drops.
  // 1. Monitors dropped frame ratio over 2-second windows: caps down ONLY on real sustained decode overload.
  // 2. Self-heals: when decode is smooth and buffer > 1.5 segments, immediately uncaps.
  // 3. Proactive buffer-driven upgrade: saturated buffer energy or healthy download speed promotes directly.
  const unstickTimer: ReturnType<typeof setInterval> | null =
    typeof setInterval === "function"
      ? setInterval(() => {
          try {
            // 1. Check real decoder health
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
                    if (dropRatio > 0.15) {
                      sustainedDropPeriods += 1;
                      if (sustainedDropPeriods >= 2) {
                        fpsDropNoted = true;
                        fpsDropAt = Date.now();
                        const cur = hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel;
                        if (cur > 0 && hls.autoLevelEnabled) {
                          hls.autoLevelCapping = cur - 1;
                        }
                      }
                    } else if (dropRatio < 0.03) {
                      sustainedDropPeriods = 0;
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

            const fwd = forwardBuffer();
            const segDur = getSegmentDuration();
            // 2. Self-healing: if buffer is healthy (> 1.5 segments) and decode is smooth, uncap!
            if (fwd > segDur * 1.5 && sustainedDropPeriods === 0) {
              if (fpsDropNoted || (typeof hls.autoLevelCapping === "number" && hls.autoLevelCapping >= 0)) {
                fpsDropNoted = false;
                try {
                  hls.autoLevelCapping = -1;
                } catch {
                  // ignore
                }
              }
            }

            if (!hls.autoLevelEnabled) return;
            if (video.paused) return;
            const levels = hls.levels ?? [];
            if (levels.length < 2) return;
            const cur = hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel;
            if (cur < 0 || cur >= levels.length - 1) return;

            // Minimum climb cushion (1.5 segments)
            const minClimbBuffer = segDur * 1.5;
            if (fwd < minClimbBuffer) return;

            // High buffer energy reduces dwell requirement (2s when buffer >= 2.5 segments)
            const minDwell = fwd >= segDur * 2.5 ? 2000 : UPGRADE_DWELL_MS;
            if (Date.now() - lastSwitchAt < minDwell) return;

            const avgRatio = getRecentAverageDownloadRatio();
            let shouldUpgrade = false;

            // Pure Buffer-Based Adaptation (BBA) Promotion:
            // 1. Saturated Buffer Energy: buffer has >= 2.5 segments (e.g. >= 15s on 6s grid, >= 20s on 8s grid) and not draining (avgRatio < 1.10)
            //    The buffer is a shock absorber: step up to higher rung immediately!
            if (fwd >= segDur * 2.5 && avgRatio < 1.10) {
              shouldUpgrade = true;
            }
            // 2. Healthy Buffer Cushion: buffer has >= 2.0 segments and downloading fast (avgRatio < 0.85)
            else if (fwd >= segDur * 2.0 && avgRatio < 0.85) {
              shouldUpgrade = true;
            }
            // 3. Fallback: if measured bandwidth meets the next rung
            else {
              const est = typeof hls.bandwidthEstimate === "number" ? hls.bandwidthEstimate : 0;
              const next = levels[cur + 1];
              const avg = next?.averageBitrate ?? next?.bitrate ?? 0;
              if (est > 0 && avg > 0 && est >= avg * 0.95 && fwd >= segDur * 1.5) {
                shouldUpgrade = true;
              }
            }

            if (shouldUpgrade) {
              // Crucial: assign nextLoadLevel (not nextAutoLevel) to actually switch the load level in auto mode
              hls.nextLoadLevel = cur + 1;
              lastSwitchAt = Date.now();
              // When buffer is healthy (>= 2.5 segments), flush future lower-rung segments beyond
              // playhead + 1.5 * segDur so HLS.js immediately fetches the crisp higher rung
              if (fwd >= segDur * 2.5) {
                try {
                  hls.trigger(Hls.Events.BUFFER_FLUSHING, {
                    startOffset: video.currentTime + segDur * 1.5,
                    endOffset: Number.POSITIVE_INFINITY,
                    type: "video",
                  });
                } catch {
                  // ignore
                }
              }
            }
          } catch {
            // telemetry only — never break playback
          }
        }, 2000)
      : null;

  let errorStreak = 0;
  hls.on(Hls.Events.ERROR, (_event, data) => {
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

    if (!data.fatal) {
      errorStreak = 0;
      return;
    }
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
        }
        break;
      }
      default:
        handle.destroy();
        video.dispatchEvent(new CustomEvent("playback-fatal"));
        break;
    }
  });

  return () => {
    try {
      if (unstickTimer) clearInterval(unstickTimer);
    } catch {
      // ignore
    }
    handle.destroy();
    clearPlaybackHandle(video);
    video.pause();
  };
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
  let targetIdx = startIndex >= 0 && variants[startIndex] ? startIndex : 0;
  let lastSwitchAt = Date.now();
  let startupCapActive = false;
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

  const forwardBuffer = (): number => {
    const ct = video.currentTime;
    for (let i = 0; i < video.buffered.length; i += 1) {
      if (video.buffered.start(i) <= ct && video.buffered.end(i) >= ct) {
        return video.buffered.end(i) - ct;
      }
    }
    return 0;
  };

  const applyPeakBitRate = (idx: number) => {
    const v = video as unknown as { webkitPreferredPeakBitRate?: number };
    if (typeof v.webkitPreferredPeakBitRate === "undefined") return;
    if (idx < 0 || !variants[idx]) {
      v.webkitPreferredPeakBitRate = 0;
      return;
    }
    const variant = variants[idx];
    const peak = variant.bandwidth;
    const avg = variant.averageBandwidth ?? peak;
    const isTop = idx === variants.length - 1;
    // Top rung (e.g. 2160p): FULLY UNCAPPED (0 = unlimited). A finite 20 Mbps
    // ceiling can still pin AVPlayer below the top variant when the manifest's
    // peak BANDWIDTH exceeds it, and it gives Apple's viewport heuristics an
    // excuse to hold 1440p. 0 removes every ceiling we control — if AVPlayer
    // still holds below top after this, it is Apple's own display-size /
    // internal-estimate decision, never our cap.
    // Intermediate rungs: constrain to this rung's peak plus 15% headroom,
    // so AVPlayer stays within this rung until BBA promotes targetIdx.
    v.webkitPreferredPeakBitRate = isTop
      ? 0
      : Math.max(peak * 1.15, avg * 1.25);
  };

  const applySource = (url: string, restoreTime: number | null) => {
    const wasPaused = video.paused;
    const resume = () => {
      if (restoreTime !== null && Number.isFinite(video.duration) && restoreTime < video.duration) {
        try {
          video.currentTime = restoreTime;
        } catch {
          // ignore seek failures during source swap
        }
      }
      if (!wasPaused) {
        void video.play().catch(() => undefined);
      }
    };
    video.addEventListener("loadedmetadata", resume, { once: true });
    video.src = url;
    video.load();
    const fixupSeek = () => {
      if (video.readyState >= 1 && restoreTime !== null) {
        try {
          if (Math.abs(video.currentTime - restoreTime) > 0.25) video.currentTime = restoreTime;
        } catch {
          // ignore
        }
      }
    };
    later(fixupSeek, 350);
    later(fixupSeek, 2000);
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
            levelIndex: selectedIndex === -1 ? matchedIdx : selectedIndex,
            auto: selectedIndex === -1,
          });
        }
      }
    }

    // 2. Decoder health & FPS drop detection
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
            if (dropRatio > 0.15) {
              sustainedDropPeriods += 1;
              if (sustainedDropPeriods >= 2) {
                fpsDropNoted = true;
                if (selectedIndex === -1 && targetIdx > 0) {
                  targetIdx -= 1;
                  lastSwitchAt = Date.now();
                  applyPeakBitRate(targetIdx);
                }
              }
            } else if (dropRatio < 0.03) {
              sustainedDropPeriods = 0;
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

    // 3. Forward buffer & Startup cap release
    const fwd = forwardBuffer();
    const segDur = 6.0;
    if (fwd > segDur * 1.5 && sustainedDropPeriods === 0 && fpsDropNoted) {
      fpsDropNoted = false;
    }

    if (startupCapActive && fwd > UP_BUFFER_S) {
      // Lift the cold-start advisory cap — the pre-commit code forgot to move
      // the ceiling here and left the ≤3 Mbps start pick pinning Safari for
      // the session. Re-apply the CURRENT target's ceiling (0/unlimited when
      // the target is already top) so the cap matches BBA intent instead of
      // fossilizing at the startup rung.
      startupCapActive = false;
      applyPeakBitRate(targetIdx);
    }

    // 4. Sample network throughput
    const segBps = getLastSegmentBitrate();
    const resBps = estimateResourceBandwidthBps();
    const measuredBw = segBps ?? resBps;
    if (measuredBw && measuredBw > 0) {
      recordThroughputSample(measuredBw);
    }

    // 5. If manually locked, do not run Auto BBA promotions
    if (selectedIndex >= 0) return;
    if (variants.length < 2) return;
    if (video.paused) return;

    // 6. Stall Prevention Downgrade
    const nowMs = Date.now();
    const timeSinceSwitch = nowMs - lastSwitchAt;

    if (fwd < 5.0 && targetIdx > 0 && timeSinceSwitch >= 2000) {
      targetIdx = Math.max(0, targetIdx - 1);
      lastSwitchAt = nowMs;
      applyPeakBitRate(targetIdx);
      return;
    }

    // 7. Ladder Promotion (Pure Buffer-Based Adaptation — buffer energy ONLY).
    // Jitter / headroom / display-size NEVER gate here: jitter is telemetry-only
    // (see getSnapshot), headroom ignores its jitter arg by design, and this
    // repo removed every maxHeight / capLevelToPlayerSize ceiling in 2bb3c49
    // (hls.js runs capLevelToPlayerSize:false; native never filters variants
    // by width/height). Saturated buffer promotes unconditionally — the 50s
    // cushion on iPad is a massive shock absorber, so probing the next rung
    // cannot stall playback even if the throughput sample is stale.
    if (!fpsDropNoted && targetIdx < variants.length - 1) {
      const candIdx = targetIdx + 1;
      const candVariant = variants[candIdx];
      const candAvg = candVariant.averageBandwidth ?? candVariant.bandwidth;
      const est = measuredBw ?? 0;

      // Generous buffer energy reduces dwell
      const minDwell = fwd >= 18.0 ? 2000 : (fwd >= 12.0 ? 4000 : UPGRADE_DWELL_MS);
      if (timeSinceSwitch < minDwell) return;

      let shouldUpgrade = false;

      // Tier A: Saturated Buffer Energy (>= 18s forward buffer, e.g. 20s - 50s on iPad):
      // PURE BBA — promote unconditionally. No throughput multiple, no jitter.
      if (fwd >= 18.0) {
        shouldUpgrade = true;
      }
      // Tier B: Healthy Buffer Cushion (>= 12s forward buffer):
      // Lenient line-rate sanity only (0.95x, no jitter inflation).
      else if (fwd >= 12.0 && (est === 0 || est >= candAvg * 0.95)) {
        shouldUpgrade = true;
      }
      // Tier C: High line rate (>= 8s forward buffer):
      else if (fwd >= 8.0 && est >= candAvg * 1.15) {
        shouldUpgrade = true;
      }

      if (shouldUpgrade) {
        targetIdx = candIdx;
        lastSwitchAt = nowMs;
        applyPeakBitRate(targetIdx);
      }
    }
  };

  const loadVariants = (attempt: number) => {
    // Seed variants were parsed up front; only re-fetch when empty.
    if (variants.length > 0) {
      emitLevels(video, handle.getLevels());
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
        if (targetIdx >= variants.length) {
          targetIdx = Math.max(0, variants.length - 1);
        }
        emitLevels(video, handle.getLevels());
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

  const unstickTimer: ReturnType<typeof setInterval> | null =
    typeof setInterval === "function"
      ? setInterval(() => {
          runNativeAbrTick();
        }, 1500)
      : null;

  const handle: PlaybackHandle = {
    engine: "native",
    engineLabel,
    setQualityLevel(index: number) {
      selectedIndex = index;
      lastEmittedHeight = 0;
      startupCapActive = false;
      const v = video as unknown as { webkitPreferredPeakBitRate?: number };
      if (typeof v.webkitPreferredPeakBitRate !== "undefined") {
        if (index < 0 || !variants[index]) {
          // Returning to Auto: determine starting target from current raster or top
          const matched = matchVariant(variants, video.videoWidth, video.videoHeight);
          targetIdx = matched ? variants.indexOf(matched) : Math.max(0, variants.length - 1);
          lastSwitchAt = Date.now();
          applyPeakBitRate(targetIdx);
        } else {
          // Manual quality lock
          const variant = variants[index];
          const peak = variant.bandwidth;
          const avg = variant.averageBandwidth ?? peak;
          // Manual quality lock — top rung is uncapped (0) so a manual 4K
          // pick can never be pinned below the top variant by our own ceiling.
          const isTop = index === variants.length - 1;
          v.webkitPreferredPeakBitRate = isTop
            ? 0
            : Math.max(peak * 1.15, avg * 1.25);
        }
      }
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
      const matched =
        selectedIndex >= 0
          ? variants[selectedIndex]
          : matchVariant(variants, video.videoWidth, video.videoHeight);
      const codecs = matched?.codecs?.split(",") ?? [];
      const levels = handle.getLevels();
      const loadIdx = matched ? variants.indexOf(matched) : (targetIdx >= 0 ? targetIdx : 0);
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
      const fwd = forwardBuffer();
      const segDur = 6.0;
      const dynamicHeadroom = calculateDynamicUpgradeHeadroom(jitter, fwd, segDur);

      const maxAuto = variants.length > 0
        ? (fpsDropNoted && targetIdx < variants.length - 1 ? targetIdx : variants.length - 1)
        : null;

      const nextLevel = auto ? targetIdx : selectedIndex;

      return {
        engine: "native",
        engineLabel,
        family,
        autoEnabled: auto,
        currentLevel: selectedIndex,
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
        width: matched?.width ?? (video.videoWidth > 0 ? video.videoWidth : null),
        height: matched?.height ?? (video.videoHeight > 0 ? video.videoHeight : null),
        videoRange: matched?.videoRange ?? null,
        supplementalCodecs: matched?.supplementalCodecs ?? null,
        variantUri: manifestUrl,
        droppedFrames: null,
        decodedFrames: null,
        bandwidthEstimate: measuredBw,
        ttfbEstimate: null,
        autoLevelCapping: fpsDropNoted ? targetIdx : null,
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
      if (unstickTimer) clearInterval(unstickTimer);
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

  // Always load master manifest so demuxed audio tracks are attached
  applySource(manifestUrl, null);
  if (targetIdx >= 0 && variants[targetIdx]) {
    // Seed the advisory ceiling through the same helper the BBA loop uses,
    // so a top-rung start opens UNCAPPED (0) instead of fossilizing a finite
    // bw*1.15 cap that would pin AVPlayer below 2160p from the first frame.
    applyPeakBitRate(targetIdx);
    try {
      const v = video as unknown as { webkitPreferredPeakBitRate?: number };
      startupCapActive =
        typeof v.webkitPreferredPeakBitRate !== "undefined" &&
        v.webkitPreferredPeakBitRate !== 0;
    } catch {
      startupCapActive = false;
    }
  }
  loadVariants(0);

  return () => {
    if (unstickTimer) clearInterval(unstickTimer);
    video.removeEventListener("loadedmetadata", runNativeAbrTick);
    video.removeEventListener("resize", runNativeAbrTick);
    video.removeEventListener("timeupdate", onThrottledTick);
    video.removeEventListener("progress", onThrottledTick);
    video.removeEventListener("error", onNativeError);
    handle.destroy();
    clearPlaybackHandle(video);
  };
}

// Pre-play range probe: fetch the first 512KB of the lowest family rung's
// first segment and convert TTFB-excluded goodput to a start rung using
// the same 1.4x comparator as probeStartIndex. Returns -1 when inconclusive
// (short read, no Range support, abort) so callers fall back unchanged.
const PROBE_RANGE_BYTES = 512 * 1024;
const PROBE_MIN_BYTES = 128 * 1024;
const PROBE_BUDGET_MS = 2000;

async function probeFamilyStartIndex(
  seed: ParsedVariant[],
  manifestUrl: string,
  signal: AbortSignal,
  ticket?: string,
  capability?: BrowserCapability | null,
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
    const playlistUrl = new URL(lowest.uri, manifestUrl).toString();
    const playlistRes = await fetch(playlistUrl, {
      cache: "no-store",
      credentials: "include",
      headers: authHeaders,
      signal,
    });
    if (playlistRes.status === 401) {
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("hafflix-auth-expired"));
      }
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
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("hafflix-auth-expired"));
      }
      return -1;
    }
    if (!segRes.ok && segRes.status !== 206) return -1;
    const reader = segRes.body?.getReader();
    if (!reader) return -1;
    let firstByteAt = 0;
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      const now = performance.now();
      if (value && value.length > 0) {
        if (!firstByteAt) firstByteAt = now;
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
    if (!(seconds > 0)) return -1;
    const goodput = (received * 8) / seconds;
    if (goodput > 0 && Number.isFinite(goodput)) {
      saveRecentBandwidth(goodput);
    }
    let pick = 0;
    seed.forEach((variant, index) => {
      const bw = variant.averageBandwidth ?? variant.bandwidth;
      // No artificial 25% penalty: if measured goodput meets variant bitrate, choose it directly!
      if (bw > 0 && goodput >= bw * 0.95) pick = index;
    });
    return pick;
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
): Promise<() => void> {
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
  try {
    const authHeaders: Record<string, string> = resolvedTicket
      ? { Authorization: `Bearer ${resolvedTicket}`, "x-playback-ticket": resolvedTicket }
      : {};
    const response = await fetchWithTimeout(
      manifestUrl,
      { cache: "no-store", credentials: "include", headers: authHeaders },
      MANIFEST_TIMEOUT_MS,
    );
    if (response.status === 401) {
      console.warn("[Playback] HTTP 401 Unauthorized fetching manifest. Triggering auth eviction.");
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("hafflix-auth-expired"));
      }
      video.dispatchEvent(new CustomEvent("playback-auth-expired"));
      throw new Error("Playback authentication expired (401)");
    }
    if (response.ok) {
      const text = await response.text();
      seed = parseMasterPlaylist(text, manifestUrl);
      if (family) {
        const filtered = seed.filter((v) => matchesFamily(family, v.codecs ?? undefined, v.videoRange));
        if (filtered.length > 0) seed = filtered;
      }
    }
  } catch {
    seed = [];
  }
  const startIndex = probeStartIndex(seed, assetIdFromManifest(manifestUrl), capability);
  // Promote-only pre-play probe: Range-fetch the first ~512KB of the lowest
  // rung's first segment and convert to a start rung. Races a 2000ms
  // budget (slow links fall back to safeMax with bounded added delay),
  // never demotes below safeMax, hard-ceiled against single-sample spikes.
  // Probe failure (timeout, short read, no Range support) is identical to
  // "no probe" — zero behavior change.
  let effectiveStart = startIndex;
  {
    const controller = new AbortController();
    try {
      const probed = await Promise.race([
        probeFamilyStartIndex(seed, manifestUrl, controller.signal, resolvedTicket, capability),
        new Promise<number>((resolve) =>
          setTimeout(() => resolve(-1), PROBE_BUDGET_MS),
        ),
      ]);
      if (probed > effectiveStart) effectiveStart = probed;
    } catch {
      // fall back to the safe pick
    } finally {
      controller.abort();
    }
  }
  try {
    const { setStartIndex } = await import("./playbackHandle");
    setStartIndex(video, effectiveStart);
  } catch {
    // reporting only — attach must not fail on it
  }
  if (shouldUseHlsJs(capability, family)) {
    return attachHlsJs(video, manifestUrl, family, effectiveStart, resolvedTicket);
  }
  if (capability.nativeHls) {
    return attachNativeHls(video, manifestUrl, family, seed, effectiveStart);
  }
  throw new Error("This browser cannot play the verified HLS media family");
}
