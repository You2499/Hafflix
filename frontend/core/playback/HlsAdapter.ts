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
//   whose bitrate the measured goodput meets (0.95x, no extra headroom).
//   No confident signal → -1 (engine auto decides).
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
  currentLevel: number;
  maxLevel: number;
}

export interface BbaEvaluationResult {
  action: "upgrade" | "downgrade" | "hold";
  targetLevel: number;
}

/**
 * THE Battery — the single buffer-based adaptation decision for BOTH engines
 * (hls.js on Chrome/Firefox, AVPlayer advisory caps on Safari).
 *
 * ONLY the forward buffer decides. No throughput estimates, no drain ratios,
 * no jitter, no headroom multipliers, no bitrate comparisons:
 * - Below 1 segment of cushion: step down one (stall prevention).
 * - Critically thin (below half a segment / 3s): step down two (emergency).
 * - At or above 3.5 segments of cushion: step up one (climb from deep water,
 *   so the post-upgrade tank survives the next stall without flinching).
 * - Everything between: hold (dead zone — no flapping).
 * Upgrade pacing (dwell) lives with the callers; this function is timeless.
 */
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

  // 3. Deep-water climb — one rung, unconditionally:
  if (currentLevel < maxLevel && forwardBufferSeconds >= segDur * 3.5) {
    return { action: "upgrade", targetLevel: currentLevel + 1 };
  }

  return { action: "hold", targetLevel: currentLevel };
}
// ---------------------------------------------------------------------------
// Upgrade pacing: upgrades only ever fire from a saturated buffer (>=
 // 3.5 segments), so a single flat anti-flap interval suffices. Downgrades
// are immediate (stall prevention). Time-based only — never throughput-based.
// ---------------------------------------------------------------------------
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
  // Tickets live 6h; a film plus pauses fits, but a stale attach-time copy
  // would 401 mid-film after a rotation. Read fresh on every request so a
  // refreshed ticket elsewhere takes effect without re-attaching.
  const readTicket = (): string | undefined => {
    if (ticket) return ticket;
    try {
      const aid = assetIdFromManifest(manifestUrl);
      if (aid && typeof sessionStorage !== "undefined") {
        return sessionStorage.getItem(`hafflix_ticket_${aid}`) ?? undefined;
      }
    } catch {
      // ignore
    }
    return undefined;
  };
  const resolvedTicket = readTicket();

  const hls = new Hls({
    enableWorker: true,
    lowLatencyMode: false,
    capLevelToPlayerSize: false,
    capLevelOnFPSDrop: false,
    startLevel: -1,
    xhrSetup: (xhr) => {
      xhr.withCredentials = true;
      const liveTicket = readTicket();
      if (liveTicket) {
        xhr.setRequestHeader("Authorization", `Bearer ${liveTicket}`);
        xhr.setRequestHeader("x-playback-ticket", liveTicket);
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
    // Neutral 1.0 factors: the hls.js throughput estimator is a spectator.
    // Every fragment decision below is overwritten by the Battery
    // (evaluateBbaTransition); these must never veto it.
    abrBandWidthFactor: 1.0,
    abrBandWidthUpFactor: 1.0,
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
  // Seek grace: scrubbing empties the tank by definition. Hold the rung while
  // seeking and briefly after, until the first post-seek fragment can land —
  // otherwise every scrub reads as an emergency and walks to rung 0.
  let lastSeekEndAt = 0;
  let hlsDestroyed = false;
  const onSeeked = () => {
    lastSeekEndAt = Date.now();
  };
  let fragmentsBufferedCount = 0;
  let pendingManualLevel: number | null = null;
  let lastFragBufferedAt = 0;
  // Decoder-health telemetry for Stats for Nerds (measurement only).
  let fpsDropNoted = false;
  let lastDecodedFrames = 0;
  let lastDroppedFrames = 0;
  let lastFpsCheckAt = 0;

  // Sliding window of throughput samples for Stats-for-Nerds telemetry.
  // Telemetry only — never a rung input. The Battery decides on buffer.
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

  // THE Battery enforcement (hls.js path): every fragment decision is ours.
  // Downgrades fire immediately; upgrades respect the dwell.
  //
  // Hands-off law (read before touching): this function WRITES nextLoadLevel
  // only to fire a downgrade or an upgrade. Holds, dwell-blocks, and grace
  // windows write NOTHING — a hold-pin here would wipe a pending upgrade pin
  // from an earlier fire, and on an idling player that wipe repeats forever
  // (each enforcement re-pinning current while the upgrade waits for a load
  // that never comes). hls-initiated moves are policed synchronously by the
  // LEVEL_SWITCHING door instead, so silence here loses nothing.
  //
  // Flush discipline (the anti-seesaw rules — read before touching):
  // 1. MEMORY: flush only when the target rung exceeds every rung flushed
  //    for before. A stale re-check of an in-flight upgrade must never dump
  //    clean water that is already on its way.
  // 2. FLOOR: never cut the tank below ~20s of cushion. Evicting down to a
  //    puddle manufactures the next downgrade; the refill window is when the
  //    line is most dangerous. Slower crispness, zero fragility.
  // 3. Downgrades reset the memory: a real step down means the buffered
  //    future genuinely is the wrong rung again, so the next climb may flush.
  let lastFlushedLevel = -1;
  // Minimum surviving cushion after any upgrade flush (seconds).
  const FLUSH_FLOOR_S = 20;
  // Battery floor ratchet: hls.minAutoLevel is a getter-only computed
  // property (assigning throws), but hls.config.minAutoBitrate is a live
  // input to that computation — first rung whose peak reaches it becomes
  // the floor. hls.js honors it on EVERY internal path (per-fragment
  // picker, abandon, error recovery), so no foreign move can slide under
  // the battery rung. 0 releases (constructor default).
  const setRatchetFloor = (level: number) => {
    try {
      const levels = hls.levels ?? [];
      const bitrate = levels[level]?.maxBitrate ?? levels[level]?.bitrate ?? 0;
      hls.config.minAutoBitrate = Math.max(0, bitrate);
    } catch {
      // ignore
    }
  };

  const enforceBbaTarget = () => {
    if (!hls.autoLevelEnabled) return;
    const levels = hls.levels ?? [];
    if (levels.length < 2) return;
    const current = hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel;
    if (current < 0) return;
    // Seek grace: scrubbing empties the tank by definition. Suppress
    // downgrade fires while seeking and briefly after (hands off entirely —
    // see the law above); upgrades and holds need no help here either.
    if (video.seeking || Date.now() - lastSeekEndAt < 2500) {
      return;
    }
    const fwd = forwardBuffer();
    const segDur = getSegmentDuration();
    const decision = evaluateBbaTransition({
      forwardBufferSeconds: fwd,
      segmentDuration: segDur,
      currentLevel: current,
      maxLevel: levels.length - 1,
    });
    if (decision.action === "downgrade") {
      lastSwitchAt = Date.now();
      lastFlushedLevel = decision.targetLevel;
      try {
        hls.nextLoadLevel = decision.targetLevel;
      } catch {
        // ignore
      }
      setRatchetFloor(decision.targetLevel);
      return;
    }
    if (decision.action === "upgrade") {
      // Upgrades always arrive with a saturated buffer (>= 3.5 segments), so
      // the dwell is a flat anti-flap interval, not a buffer-scaled one.
      // Dwell-blocked or dead-zone holds write NOTHING: touching nextLoadLevel
      // here would wipe a pending upgrade pin from an earlier fire.
      if (Date.now() - lastSwitchAt < UPGRADE_DWELL_MS) {
        return;
      }
      lastSwitchAt = Date.now();
      try {
        hls.nextLoadLevel = decision.targetLevel;
      } catch {
        // ignore
      }
      // Guarded flush: only on a genuine rung change past everything flushed
      // before, and never below the cushion floor. Stale re-checks of an
      // in-flight upgrade change nothing and dump nothing.
      if (decision.targetLevel > lastFlushedLevel && fwd > FLUSH_FLOOR_S) {
        lastFlushedLevel = decision.targetLevel;
        try {
          hls.trigger(Hls.Events.BUFFER_FLUSHING, {
            startOffset: video.currentTime + Math.max(segDur * 1.5, FLUSH_FLOOR_S),
            endOffset: Number.POSITIVE_INFINITY,
            type: "video",
          });
        } catch {
          // ignore
        }
      }
      return;
    }
    // Hold: hands off. The LEVEL_SWITCHING door polices foreign moves
    // synchronously; writing here would only clobber a pending upgrade.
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
        // Full manual freedom on return: the ratchet re-engages from reality
        // on the next battery fire or real switch.
        setRatchetFloor(-1);
      } else {
        pendingManualLevel = index;
        // A human outranks the battery: drop the ratchet so manual picks
        // below the floor are never vetoed.
        setRatchetFloor(-1);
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
      // Idempotent: fatal paths and React cleanup both land here. Clearing
      // the interval and the handle registry inside (mirroring native)
      // means a second call is a no-op instead of a use-after-destroy.
      if (hlsDestroyed) return;
      hlsDestroyed = true;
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
    // THE single door: EVERY rung change, whoever ordered it (our timer, our
    // fragment enforcement, or hls.js's own estimator), gets the Battery
    // verdict stamped synchronously before anything loads. There is no gap
    // between "hls.js decides" and "we correct it" anymore, because nothing
    // loads unstamped.
    //
    // Hands-off law (same as enforcement): the ONLY write here is a
    // battery-ordered downgrade. Holds and aligned climbs pass through
    // UNTOUCHED — writing nextLoadLevel on opposed moves clobbers pending
    // upgrade pins (the pin-war that froze climbs at fat buffers). Downward
    // protection below the battery floor comes from the minAutoLevel ratchet
    // (set on every downgrade fire and real switch), which hls.js honors on
    // ALL its internal paths — no per-event wrestling required.
    const levels = hls.levels ?? [];
    if (levels.length >= 2 && lastLevel >= 0) {
      const decision = evaluateBbaTransition({
        forwardBufferSeconds: forwardBuffer(),
        segmentDuration: getSegmentDuration(),
        currentLevel: lastLevel,
        maxLevel: levels.length - 1,
      });
      if (decision.action === "downgrade") {
        // Stall risk outranks everything, including grace windows.
        try {
          hls.nextLoadLevel = decision.targetLevel;
        } catch {
          // ignore
        }
        lastLevel = decision.targetLevel;
        return;
      }
      if (target === decision.targetLevel && target !== lastLevel) {
        // Genuine aligned climb (ours or foreign): record it so the dwell
        // spaces what follows. Nothing is written: the pin (ours) or the
        // initiator's value (theirs) already says the right rung.
        const climbing = target > lastLevel;
        lastLevel = target;
        if (climbing) lastSwitchAt = now;
        return;
      }
      // Opposed move: touch nothing. The ratchet floor bars anything below
      // the battery rung inside hls.js itself, and the next enforcement
      // corrects anything above within a fragment. Any write here risks
      // wiping a pending upgrade pin.
      return;
    }
    lastSwitchAt = now;
    lastLevel = target;
  });

  hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
    const level = hls.levels[data.level];
    lastSwitchAt = Date.now();
    lastLevel = data.level;
    // Re-ratchet the floor on every real switch (up or down): the floor
    // always equals the rung actually playing, never a stale guess.
    setRatchetFloor(data.level);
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

  hls.on(Hls.Events.FRAG_BUFFERED, (_event, data) => {
    fragmentsBufferedCount += 1;
    lastFragBufferedAt = Date.now();
    const duration = data.frag?.duration;
    const total = data.stats?.total;
    if (duration && duration > 0 && total && total > 0) {
      fragmentBitrate = (total * 8) / duration;
    }

    // Record throughput sample for Stats-for-Nerds telemetry only.
    // The Battery ignores it: forward buffer alone picks the rung.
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
    enforceBbaTarget();
  });

  // Decoder Health telemetry (measurement only — decode trouble NEVER
  // moves the rung; only the forward buffer decides. Dropped-frame counts
  // stay visible in Stats for Nerds):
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
                    // Telemetry flag only — never steers the rung.
                    fpsDropNoted = dropRatio > 0.15 ? true : dropRatio < 0.03 ? false : fpsDropNoted;
                  }
                }
                lastDecodedFrames = q.totalVideoFrames;
                lastDroppedFrames = q.droppedVideoFrames;
                lastFpsCheckAt = now;
              } catch {
                // ignore
              }
            }

            // 2. The Battery owns every fragment decision (buffer-only).
            if (!video.paused) {
              enforceBbaTarget();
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

  return () => {
    video.removeEventListener("seeked", onSeeked);
    handle.destroy();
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
  // Seek grace (mirrors the hls.js path): scrubbing empties the tank by
  // definition — hold the rung while seeking and briefly after.
  let lastSeekEndAt = 0;
  const onNativeSeeked = () => {
    lastSeekEndAt = Date.now();
  };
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
                  // Telemetry flag only — decode trouble NEVER moves the rung;
                  // only the forward buffer decides.
                  if (dropRatio > 0.15) {
                    sustainedDropPeriods += 1;
                    if (sustainedDropPeriods >= 2) {
                      fpsDropNoted = true;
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

    // 5. If manually locked, seeking, or freshly seeked, do not run Auto BBA.
    // A post-seek tank reads ~0 by definition; deciding from it walks to
    // rung 0 while the first post-seek fragment is still in flight.
    if (selectedIndex >= 0) return;
    if (variants.length < 2) return;
    if (video.paused) return;
    if (video.seeking || Date.now() - lastSeekEndAt < 2500) return;

    // 6. THE Battery (buffer-only): forward buffer alone picks the rung.
    // Downgrades apply immediately (stall prevention); upgrades respect a
    // dwell so a fat buffer cannot flap. No throughput multiples, no jitter,
    // no estimator gates — those readings stay in Stats for Nerds only.
    const nowMs = Date.now();
    const timeSinceSwitch = nowMs - lastSwitchAt;

    const decision = evaluateBbaTransition({
      forwardBufferSeconds: fwd,
      segmentDuration: 6.0,
      currentLevel: Math.max(0, Math.min(targetIdx, variants.length - 1)),
      maxLevel: variants.length - 1,
    });
    if (decision.action === "downgrade") {
      targetIdx = decision.targetLevel;
      lastSwitchAt = nowMs;
      applyPeakBitRate(targetIdx);
    } else if (decision.action === "upgrade") {
      // Upgrades only fire from a saturated buffer, so the flat dwell applies.
      if (timeSinceSwitch >= UPGRADE_DWELL_MS) {
        targetIdx = decision.targetLevel;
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

      const maxAuto = variants.length > 0 ? variants.length - 1 : null;

      const nextLevel = auto ? targetIdx : selectedIndex;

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
  video.addEventListener("seeked", onNativeSeeked);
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
    video.removeEventListener("seeked", onNativeSeeked);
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
    const playlistUrl = new URL(lowest.uri, manifestUrl).toString();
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
      { cache: "no-store", credentials: "include", headers: authHeaders },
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
        probeFamilyStartIndex(seed, manifestUrl, controller.signal, resolvedTicket, capability, markAuthFailed),
        new Promise<number>((resolve) =>
          setTimeout(() => resolve(-1), PROBE_BUDGET_MS),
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
      if (probed > effectiveStart) effectiveStart = probed;
    } catch (err) {
      if (authFailed) throw err;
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
