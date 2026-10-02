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
  matchVariant,
  parseMasterPlaylist,
  type ParsedVariant,
} from "./playlist";
import { getProbedBandwidth } from "../../lib/network-probe";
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
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local");
}

function priorBandwidthBps(assetId: string | null): number | null {
  // Modal pre-probe wins: measured against this title's own segments
  // while the viewer was deciding. Fresh (2 min TTL) or ignored.
  if (assetId) {
    const probed = getProbedBandwidth(assetId);
    if (probed && probed > 0) return probed;
  }
  const nav = typeof navigator !== "undefined"
    ? (navigator as Navigator & { connection?: { downlink?: number } }).connection
    : undefined;
  const downlink = nav?.downlink;
  if (downlink && downlink > 0) return downlink * 1_000_000;
  return estimateResourceBandwidthBps();
}

function assetIdFromManifest(manifestUrl: string): string | null {
  const match = manifestUrl.match(/\/media\/([^/]+)\//);
  return match ? match[1] : null;
}

export function probeStartIndex(variants: ParsedVariant[], assetId: string | null = null): number {  if (variants.length === 0) return -1;
  if (isLocalOrigin()) return variants.length - 1;
  const prior = priorBandwidthBps(assetId);
  if (!prior || prior <= 0) {
    // Remote connection without prior probe: default to a cold low rung
    // (<= 3 Mbps, typically 720p) rather than -1 which would risk Hls.js
    // picking 4K and stalling the tunnel for 20-40s on the first 6s
    // fragment. Buffer-gated upgrades climb from here within seconds on a
    // healthy link; a slow start beats a frozen start.
    const safeMax = 3_000_000;
    let safePick = 0;
    variants.forEach((variant, index) => {
      const bw = variant.averageBandwidth ?? variant.bandwidth;
      if (bw > 0 && bw <= safeMax) safePick = index;
    });
    return safePick;
  }
  let pick = 0;
  variants.forEach((variant, index) => {
    const bw = variant.averageBandwidth ?? variant.bandwidth;
    if (bw > 0 && prior > bw * UPGRADE_HEADROOM) pick = index;
  });
  return pick;
}
// - Downgrades apply immediately (stall prevention first).
// - Upgrades require a dwell interval since the last switch plus a healthy
//   forward buffer, enforced via autoLevelCapping so hls.js auto cannot
//   flap between adjacent rungs. Deliberately NO bandwidth-headroom gate:
//   headroom estimates anchor to where playback started, so a session that
//   opened low on a great link would never qualify to climb. Time +
//   buffer is the reliable upgrade signal; a wrong step simply re-buffers
//   into 20s+ of cushion and steps back down.
// ---------------------------------------------------------------------------
const UPGRADE_DWELL_MS = 8000;
const UPGRADE_MIN_BUFFER_S = 8;
const UPGRADE_HEADROOM = 1.4;
const DOWNGRADE_BUFFER_S = 6;

function attachHlsJs(
  video: HTMLVideoElement,
  manifestUrl: string,
  family: MediaFamily | null,
  startLevel: number,
): () => void {
  const hls = new Hls({
    enableWorker: true,
    lowLatencyMode: false,
    capLevelToPlayerSize: false,
    capLevelOnFPSDrop: true,
    startLevel: -1,
    // Start optimistic on localhost; use a safe 8 Mbps default on remote tunnels
    // so playback starts instantly on 1080p without an immediate downgrade panic.
    abrEwmaDefaultEstimate: isLocalOrigin() ? 50_000_000 : 8_000_000,
    abrEwmaDefaultEstimateMax: 200_000_000,
    abrEwmaFastVoD: 4,
    abrEwmaSlowVoD: 8,
    abrBandWidthFactor: 0.85,
    // Conservative upgrades: only step up with real headroom (>1.4x required).
    abrBandWidthUpFactor: 0.70,
    maxStarvationDelay: 4,
    maxLoadingDelay: 4,
    // Disable prefetching during startup to eliminate in-flight fragment aborts
    startFragPrefetch: false,
    backBufferLength: 20,
    maxBufferLength: 14,
    // Approved 2026-10: save less so ABR keeps re-evaluating. 80s remote
    // banked a minute of low rung then parked (no loads = no new bandwidth
    // samples = nextAutoLevel frozen at rung 0 forever). 32s ceiling keeps
    // ~5 fragments in flight rotation and forces a decision every ~15-20s.
    maxMaxBufferLength: isLocalOrigin() ? 30 : 32,
    maxBufferSize: (isLocalOrigin() ? 60 : 80) * 1024 * 1024,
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
    if (Date.now() - lastForceDowngradeAt < UPGRADE_DWELL_MS) return;
    if (forwardBuffer() < DOWNGRADE_BUFFER_S) {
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
        } catch {
          // ignore
        }
        try {
          hls.currentLevel = clamped;
        } catch {
          // native fallback path handles this; keep nextLevel set above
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
      // A probed start rung pins the FIRST fragment only — auto stays on.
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
      if (sinceSwitch < UPGRADE_DWELL_MS || buf < UPGRADE_MIN_BUFFER_S) {
        // Not patient enough — hold the current rung via the cap ONLY.
        // Never assign a fixed nextLevel/currentLevel here: in hls.js that
        // engages manual mode and permanently disables ABR.
        // Deliberately NOT stamping lastSwitchAt here: blocked attempts must
        // not extend their own dwell, or repeated attempts would hold the
        // upgrade off forever.
        hls.autoLevelCapping = lastLevel;
        later(() => {
          // Release with -1 (hls.js's uncapped sentinel). Infinity is NOT
          // equivalent here — only -1 restores maxAutoLevel fully.
          hls.autoLevelCapping = -1;
        }, Math.max(2000, UPGRADE_DWELL_MS - sinceSwitch));
        return;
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

  // FPS-drop caps are sticky for the session and invisible to the buffer
  // watcher: note them, then auto-clear on sustained healthy buffer (the
  // drop was tunnel jank, not decode weakness). Timeout release covers
  // the buffer-full starvation case where FRAG_BUFFERED never fires.
  hls.on(Hls.Events.FPS_DROP, () => {
    fpsDropNoted = true;
    fpsDropAt = Date.now();
    later(() => {
      if (fpsDropNoted && Date.now() - fpsDropAt >= 10000) {
        try {
          if (forwardBuffer() > UP_BUFFER_S) {
            fpsDropNoted = false;
            hls.autoLevelCapping = -1;
          }
        } catch {
          // keep playback over cap hygiene
        }
      }
    }, 10000);
  });

  hls.on(Hls.Events.FRAG_BUFFERED, (_event, data) => {
    fragmentsBufferedCount += 1;
    lastFragBufferedAt = Date.now();
    const duration = data.frag?.duration;
    const total = data.stats?.total;
    if (duration && duration > 0 && total && total > 0) {
      fragmentBitrate = (total * 8) / duration;
    }
    if (fpsDropNoted && forwardBuffer() > UP_BUFFER_S) {
      fpsDropNoted = false;
      try {
        hls.autoLevelCapping = -1;
      } catch {
        // keep playback over cap hygiene
      }
    }
    maybeForceDowngrade();
  });

  // Buffer-full unstick + FPS-note janitor: with a fat buffer hls.js loads
  // nothing, so bwEstimator.sample() never runs and nextAutoLevel freezes
  // at the low rung forever. Every 5s, if auto + fat buffer + stuck on
  // non-top rung while the EWMA estimate already clears the next rung's
  // average, nudge one step up. Same tick clears a stale FPS note when
  // the decoder is provably healthy (top MaxAuto + fat buffer) — a
  // startup jank note must not orange-glow the whole movie. Downgrade
  // path (thin buffer) still wins immediately.
  const unstickTimer: ReturnType<typeof setInterval> | null =
    typeof setInterval === "function"
      ? setInterval(() => {
          try {
            // Janitor runs even when paused/locked: a stale note is stale.
            if (fpsDropNoted) {
              try {
                const capNow = hls.autoLevelCapping;
                const maxNow = (hls as unknown as { maxAutoLevel?: number }).maxAutoLevel;
                const lvLen = (hls.levels ?? []).length;
                const uncapped =
                  !(typeof capNow === "number" && Number.isFinite(capNow) && capNow >= 0) ||
                  (typeof maxNow === "number" && lvLen > 0 && maxNow >= lvLen - 1);
                if (uncapped && forwardBuffer() > UP_BUFFER_S) {
                  fpsDropNoted = false;
                  try {
                    hls.autoLevelCapping = -1;
                  } catch {
                    // ignore
                  }
                }
              } catch {
                // ignore janitor failure
              }
            }
            if (!hls.autoLevelEnabled) return;
            if (video.paused) return;
            const levels = hls.levels ?? [];
            if (levels.length < 2) return;
            const cur = hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel;
            if (cur < 0 || cur >= levels.length - 1) return;
            const fwd = forwardBuffer();
            if (fwd < 20) return;
            if (Date.now() - lastSwitchAt < UPGRADE_DWELL_MS) return;
            const est =
              typeof hls.bandwidthEstimate === "number" ? hls.bandwidthEstimate : 0;
            if (!(est > 0)) return;
            const next = levels[cur + 1];
            const avg = next?.averageBitrate ?? next?.bitrate ?? 0;
            if (!(avg > 0)) return;
            if (est * 0.7 >= avg) {
              hls.nextAutoLevel = cur + 1;
            }
          } catch {
            // telemetry only — never break playback
          }
        }, 5000)
      : null;

  let errorStreak = 0;
  hls.on(Hls.Events.ERROR, (_event, data) => {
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
  // Consecutive advisory-lock misses on native: Safari ignored the ceiling
  // twice running, so release honestly instead of displaying a fake lock.
  let nativeMismatchCount = 0;
  // True while the cold-start advisory cap (probeStartIndex pick) is the
  // active ceiling; cleared on healthy buffer (syncFromElement) or the
  // moment the user locks manually (setQualityLevel owns the cap after).
  let startupCapActive = false;
  let destroyed = false;
  let lastEmittedHeight = 0;
  const engineLabel = family
    ? `Native HLS ABR · ${family}`
    : "Native HLS ABR";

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

  const syncFromElement = () => {
    if (video.videoWidth <= 0 || video.videoHeight <= 0) return;
    // Revisit the cold-start advisory cap on healthy buffer: the safe
    // ≤3 Mbps start pick would otherwise ceiling Safari for the session.
    // Manual locks re-apply their own cap via setQualityLevel, so only the
    // startup cap is ever auto-cleared here.
    if (startupCapActive) {
      try {
        const ct = video.currentTime;
        let fwd = 0;
        for (let i = 0; i < video.buffered.length; i += 1) {
          if (video.buffered.start(i) <= ct && video.buffered.end(i) >= ct) {
            fwd = video.buffered.end(i) - ct;
            break;
          }
        }
        if (fwd > UP_BUFFER_S) {
          const v = video as unknown as { webkitPreferredPeakBitRate?: number };
          if (typeof v.webkitPreferredPeakBitRate !== "undefined") {
            v.webkitPreferredPeakBitRate = 0;
          }
          startupCapActive = false;
        }
      } catch {
        // keep the cap on read failure
      }
    }
    if (video.videoHeight === lastEmittedHeight && selectedIndex === -1) return;
    const matched = matchVariant(variants, video.videoWidth, video.videoHeight);
    if (!matched) return;
    lastEmittedHeight = video.videoHeight;
    // Verify the advisory lock against reality: if Safari settled on a
    // different raster twice in a row, release to Auto honestly instead of
    // displaying a lock that isn't holding.
    if (selectedIndex >= 0 && variants[selectedIndex]) {
      const requested = variants[selectedIndex];
      if (requested.height !== matched.height) {
        nativeMismatchCount += 1;
        if (nativeMismatchCount >= 2) {
          nativeMismatchCount = 0;
          selectedIndex = -1;
          try {
            const v = video as unknown as { webkitPreferredPeakBitRate?: number };
            if (typeof v.webkitPreferredPeakBitRate !== "undefined") {
              v.webkitPreferredPeakBitRate = 0;
            }
          } catch {
            // ignore
          }
        }
      } else {
        nativeMismatchCount = 0;
      }
    }
    const index = variants.indexOf(matched);
    emitLevelSwitched(video, {
      height: matched.height ?? video.videoHeight,
      width: matched.width ?? video.videoWidth,
      bitrate: matched.averageBandwidth ?? matched.bandwidth,
      levelIndex: selectedIndex === -1 ? index : selectedIndex,
      auto: selectedIndex === -1,
    });
  };

  const loadVariants = (attempt: number) => {
    // Seed variants were parsed up front; only re-fetch when empty.
    if (variants.length > 0) {
      emitLevels(video, handle.getLevels());
      syncFromElement();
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
        emitLevels(video, handle.getLevels());
        syncFromElement();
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

  const handle: PlaybackHandle = {
    engine: "native",
    engineLabel,
    setQualityLevel(index: number) {
      selectedIndex = index;
      lastEmittedHeight = 0;
      // Manual choice owns the ceiling from here: the startup cap is
      // superseded (never auto-cleared over an explicit lock).
      startupCapActive = false;
      // On Safari/Native HLS: Never set video.src to a video-only variant playlist,
      // as that strips demuxed audio completely! Instead, constrain AVPlayer's
      // native ABR engine using webkitPreferredPeakBitRate.
      const v = video as unknown as { webkitPreferredPeakBitRate?: number };
      if (typeof v.webkitPreferredPeakBitRate !== "undefined") {
        if (index < 0 || !variants[index]) {
          v.webkitPreferredPeakBitRate = 0; // 0 = unlimited auto ABR
        } else {
          const bw = variants[index].averageBandwidth ?? variants[index].bandwidth;
          v.webkitPreferredPeakBitRate = bw ? bw * 1.15 : 0;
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
      const loadIdx = matched ? variants.indexOf(matched) : -1;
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

      return {
        engine: "native",
        engineLabel,
        family,
        autoEnabled: auto,
        currentLevel: selectedIndex,
        nextAutoLevel: auto ? loadIdx : selectedIndex,
        loadLevel: auto ? loadIdx : selectedIndex,
        levels,
        currentBitrate: matched ? matched.averageBandwidth ?? matched.bandwidth : null,
        playlistBitrate: matched?.bandwidth ?? null,
        fragmentBitrate: null,
        measuredBandwidth: estimateResourceBandwidthBps(),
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
        bandwidthEstimate: estimateResourceBandwidthBps(),
        ttfbEstimate: null,
        autoLevelCapping: null,
        maxAutoLevel: null,
        lastFragAgeMs: null,
        fpsDropNoted: null,
      };
    },
    destroy() {
      destroyed = true;
      // Release the advisory bitrate cap: the element is reused across
      // titles, and a stale lock would silently cap the next title.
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
  video.addEventListener("loadedmetadata", syncFromElement);
  video.addEventListener("resize", syncFromElement);
  video.addEventListener("error", onNativeError);

  // Always load master manifest so demuxed audio tracks are attached
  applySource(manifestUrl, null);
  if (startIndex >= 0 && variants[startIndex]) {
    selectedIndex = startIndex;
    const v = video as unknown as { webkitPreferredPeakBitRate?: number };
    if (typeof v.webkitPreferredPeakBitRate !== "undefined") {
      const bw = variants[startIndex].averageBandwidth ?? variants[startIndex].bandwidth;
      if (bw) {
        v.webkitPreferredPeakBitRate = bw * 1.15;
        startupCapActive = true;
      }
    }
  }
  loadVariants(0);

  return () => {
    video.removeEventListener("loadedmetadata", syncFromElement);
    video.removeEventListener("resize", syncFromElement);
    video.removeEventListener("error", onNativeError);
    handle.destroy();
    clearPlaybackHandle(video);
  };
}

// Pre-play range probe: fetch the first ~2MB of the lowest family rung's
// first segment and convert TTFB-excluded goodput to a start rung using
// the same 1.4x comparator as probeStartIndex. Returns -1 when inconclusive
// (short read, no Range support, abort) so callers fall back unchanged.
const PROBE_RANGE_BYTES = 2 * 1024 * 1024;
const PROBE_MIN_BYTES = 256 * 1024;
const PROBE_BUDGET_MS = 1200;

async function probeFamilyStartIndex(
  seed: ParsedVariant[],
  manifestUrl: string,
  signal: AbortSignal,
): Promise<number> {
  if (seed.length === 0) return -1;
  // Seed variants arrive bandwidth-ascending: index 0 is the cheapest rung.
  const lowest = seed[0];
  try {
    const playlistUrl = new URL(lowest.uri, manifestUrl).toString();
    const playlistRes = await fetch(playlistUrl, { cache: "no-store", signal });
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
      headers: { Range: `bytes=0-${PROBE_RANGE_BYTES - 1}` },
      signal,
    });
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
    let pick = 0;
    seed.forEach((variant, index) => {
      const bw = variant.averageBandwidth ?? variant.bandwidth;
      if (bw > 0 && goodput > bw * UPGRADE_HEADROOM) pick = index;
    });
    // Hard ceiling against single-sample spikes on bursty links.
    let ceiling = 0;
    seed.forEach((variant, index) => {
      const bw = variant.averageBandwidth ?? variant.bandwidth;
      if (bw > 0 && goodput / 1.2 >= bw) ceiling = Math.max(ceiling, index);
    });
    return Math.min(pick, ceiling);
  } catch {
    return -1;
  }
}

export async function attachHls(  video: HTMLVideoElement,
  manifestUrl: string,
  capability: BrowserCapability,
  family: MediaFamily | null = null,
): Promise<() => void> {
  // Probe the master BEFORE attaching so both engines open on the right
  // rung instead of the bottom one.
  let seed: ParsedVariant[] = [];
  try {
    const response = await fetchWithTimeout(
      manifestUrl,
      { cache: "no-store" },
      MANIFEST_TIMEOUT_MS,
    );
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
  const startIndex = probeStartIndex(seed, assetIdFromManifest(manifestUrl));
  // Promote-only pre-play probe: Range-fetch the first ~2MB of the lowest
  // rung's first segment and convert to a start rung. Races a 1200ms
  // budget (slow links fall back to safeMax with bounded added delay),
  // never demotes below safeMax, hard-ceiled against single-sample spikes.
  // Probe failure (timeout, short read, no Range support) is identical to
  // "no probe" — zero behavior change.
  let effectiveStart = startIndex;
  {
    const controller = new AbortController();
    try {
      const probed = await Promise.race([
        probeFamilyStartIndex(seed, manifestUrl, controller.signal),
        new Promise<number>((resolve) =>
          window.setTimeout(() => resolve(-1), PROBE_BUDGET_MS),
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
    return attachHlsJs(video, manifestUrl, family, effectiveStart);
  }
  if (capability.nativeHls) {
    return attachNativeHls(video, manifestUrl, family, seed, effectiveStart);
  }
  throw new Error("This browser cannot play the verified HLS media family");
}
