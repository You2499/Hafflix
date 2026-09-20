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

function matchesFamily(family: MediaFamily | null, codec: string | undefined): boolean {
  if (!codec || !family) return true;
  if (family === "h264-sdr") return codec.includes("avc1");
  return codec.includes("hvc1") || codec.includes("hev1") || codec.includes("dvh1") || codec.includes("dvhe");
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
  if (family.startsWith("dolby-vision")) {
    return (
      MediaSource.isTypeSupported('video/mp4; codecs="dvh1.05.06"') ||
      MediaSource.isTypeSupported('video/mp4; codecs="dvhe.05.06"') ||
      MediaSource.isTypeSupported('video/mp4; codecs="dvh1.08.06"')
    );
  }
  return (
    MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L93.B0"') ||
    MediaSource.isTypeSupported('video/mp4; codecs="hvc1.2.4.L153.B0"') ||
    MediaSource.isTypeSupported('video/mp4; codecs="hev1.1.6.L93.B0"')
  );
}

function shouldUseHlsJs(capability: BrowserCapability, family: MediaFamily | null): boolean {
  return Boolean(Hls.isSupported() && mseSupportsFamily(family, capability));
}

function emitLevels(video: HTMLVideoElement, levels: QualityLevel[]): void {
  if (typeof video.dispatchEvent !== "function") return;
  video.dispatchEvent(new CustomEvent("hls-levels", { detail: { levels } }));
}

function emitLevelSwitched(
  video: HTMLVideoElement,
  detail: { height: number; bitrate: number; levelIndex: number; auto: boolean },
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
  items: Array<{ height?: number | null; width?: number | null; bitrate?: number | null; name?: string | null }>,
): QualityLevel[] {
  return items.map((item, index) => ({
    index,
    height: item.height ?? 0,
    width: item.width ?? undefined,
    bitrate: item.bitrate ?? undefined,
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

export function probeStartIndex(variants: ParsedVariant[], assetId: string | null = null): number {
  if (variants.length === 0) return -1;
  if (isLocalOrigin()) return variants.length - 1;
  const prior = priorBandwidthBps(assetId);
  if (!prior || prior <= 0) return -1;
  let pick = 0;
  variants.forEach((variant, index) => {
    const bw = variant.averageBandwidth ?? variant.bandwidth;
    if (bw > 0 && prior > bw * UPGRADE_HEADROOM) pick = index;
  });
  return pick;
}
// - Downgrades apply immediately (stall prevention first).
// - Upgrades require sustained headroom + healthy buffer + a dwell interval
//   since the last switch, enforced via autoLevelCapping so hls.js auto
//   cannot flap between adjacent rungs.
// ---------------------------------------------------------------------------
const UPGRADE_DWELL_MS = 8000;const UPGRADE_MIN_BUFFER_S = 15;
const UPGRADE_HEADROOM = 1.4;
const DOWNGRADE_BUFFER_S = 6;
const DOWNGRADE_HEADROOM = 0.8;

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
    // Start optimistic: same-machine / fast links should park at the top
    // rung immediately instead of climbing from 480p.
    abrEwmaDefaultEstimate: 50_000_000,
    abrEwmaDefaultEstimateMax: 200_000_000,
    abrEwmaFastVoD: 4,
    abrEwmaSlowVoD: 12,
    abrBandWidthFactor: 0.9,
    // Conservative upgrades: only step up with real headroom.
    abrBandWidthUpFactor: 0.75,
    maxStarvationDelay: 4,
    maxLoadingDelay: 4,
    startFragPrefetch: true,
    backBufferLength: 90,
    maxBufferLength: 45,
    maxMaxBufferLength: 90,
    maxBufferSize: 220 * 1024 * 1024,
    maxBufferHole: 0.5,
  });

  (video as unknown as { _hls?: Hls })._hls = hls;
  let fragmentBitrate: number | null = null;
  let lastSwitchAt = 0;
  let lastLevel = -1;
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

  const maybeForceDowngrade = () => {
    if (!hls.autoLevelEnabled) return;
    const levels = hls.levels ?? [];
    if (levels.length < 2) return;
    const current = hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel;
    if (current <= 0) return;
    const bw = hls.bandwidthEstimate;
    const currentBw = levels[current]?.bitrate ?? 0;
    if (forwardBuffer() < DOWNGRADE_BUFFER_S && bw > 0 && currentBw > 0 && bw < currentBw * DOWNGRADE_HEADROOM) {
      // Urgent: buffer thin AND throughput below current rung — step down now
      // instead of waiting for a stall.
      hls.nextLevel = current - 1;
    }
  };

  const handle: PlaybackHandle = {
    engine: "hls.js",
    engineLabel,
    setQualityLevel(index: number) {
      if (index < 0) {
        // Back to Auto: release any caps and let the controller decide.
        hls.autoLevelCapping = Number.POSITIVE_INFINITY;
        hls.nextLevel = -1;
        hls.currentLevel = -1;
      } else {
        hls.currentLevel = index;
      }
    },
    getQualityLevel() {
      return hls.autoLevelEnabled ? -1 : hls.currentLevel;
    },
    getLevels() {
      return toQualityLevels(
        hls.levels.map((level) => ({
          height: level.height,
          width: level.width,
          bitrate: level.bitrate,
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
      };
    },
    destroy() {
      delete (video as unknown as { _hls?: Hls })._hls;
      hls.destroy();
    },
  };

  setPlaybackHandle(video, handle);
  hls.attachMedia(video);
  hls.on(Hls.Events.MEDIA_ATTACHED, () => hls.loadSource(manifestUrl));

  const selectDefaultAudioTrack = () => {
    if (!hls.audioTracks || hls.audioTracks.length === 0) return;
    const defaultIdx = hls.audioTracks.findIndex(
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
          if (!matchesFamily(family, hls.levels[i]?.videoCodec)) {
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
    emitLevels(video, handle.getLevels());
    // Stay in Auto: -1 lets the ABR controller (plus our guard below)
    // pick the start rung from the optimistic bandwidth estimate.
    // A probed start rung pins the FIRST fragment only — auto stays on.
    if (startLevel >= 0 && startLevel < hls.levels.length) {
      hls.startLevel = startLevel;
    } else {
      hls.startLevel = -1;
    }
    hls.currentLevel = -1;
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
      const levels = hls.levels ?? [];
      const targetBw = levels[target]?.bitrate ?? 0;
      const bw = hls.bandwidthEstimate ?? 0;
      const sinceSwitch = now - lastSwitchAt;
      const buf = forwardBuffer();
      const headroomOk = targetBw > 0 && bw > 0 ? bw > targetBw * UPGRADE_HEADROOM : true;
      if (sinceSwitch < UPGRADE_DWELL_MS || buf < UPGRADE_MIN_BUFFER_S || !headroomOk) {
        // Not patient enough — hold the current rung. Re-arm the cap so
        // the controller re-evaluates on the next fragment instead of
        // flapping, then release shortly after to allow a legit climb.
        hls.autoLevelCapping = lastLevel;
        later(() => {
          if (hls.autoLevelEnabled) hls.autoLevelCapping = Number.POSITIVE_INFINITY;
        }, Math.max(1000, UPGRADE_DWELL_MS - sinceSwitch));
        hls.nextLevel = lastLevel;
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
    if (level) {
      emitLevelSwitched(video, {
        height: level.height,
        bitrate: level.bitrate,
        levelIndex: data.level,
        auto: hls.autoLevelEnabled,
      });
    }
  });

  hls.on(Hls.Events.FRAG_BUFFERED, (_event, data) => {
    const duration = data.frag?.duration;
    const total = data.stats?.total;
    if (duration && duration > 0 && total && total > 0) {
      fragmentBitrate = (total * 8) / duration;
    }
    maybeForceDowngrade();
  });

  let errorStreak = 0;
  hls.on(Hls.Events.ERROR, (_event, data) => {
    if (!data.fatal) {
      errorStreak = 0;
      return;
    }
    errorStreak += 1;
    if (errorStreak > 6) {
      // Bounded: stop hammering a dead stream and surface the failure.
      hls.destroy();
      video.dispatchEvent(new CustomEvent("playback-fatal"));
      return;
    }
    switch (data.type) {
      case Hls.ErrorTypes.NETWORK_ERROR:
        hls.startLoad();
        break;
      case Hls.ErrorTypes.MEDIA_ERROR:
        hls.recoverMediaError();
        break;
      default:
        hls.destroy();
        video.dispatchEvent(new CustomEvent("playback-fatal"));
        break;
    }
  });

  return () => {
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
  let destroyed = false;
  let lastEmittedHeight = 0;
  // Starting lock: open directly on the probed rung's variant playlist so
  // the first frame is already correct, then hand over to the master for
  // full Safari ABR. Cleared by any manual selection.
  let startingLock = false;
  let handoffTimer: ReturnType<typeof setTimeout> | null = null;
  let handoffDone = false;
  const engineLabel = family
    ? `Native HLS ABR · ${family}`
    : "Native HLS ABR";

  const forwardBuffer = (): number => {
    const ct = video.currentTime;
    for (let i = 0; i < video.buffered.length; i += 1) {
      if (video.buffered.start(i) <= ct && video.buffered.end(i) >= ct) {
        return video.buffered.end(i) - ct;
      }
    }
    return 0;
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
    // Listener BEFORE src assignment: cached metadata can fire
    // synchronously and a post-assignment listener would miss it.
    video.addEventListener("loadedmetadata", resume, { once: true });
    video.src = url;
    video.load();
    // Safety net: if metadata was already available the event may not
    // re-fire — resume on the next tick when ready.
    later(() => {
      if (video.readyState >= 1 && restoreTime !== null) {
        try {
          if (Math.abs(video.currentTime - restoreTime) > 0.5) video.currentTime = restoreTime;
        } catch {
          // ignore
        }
      }
    }, 350);
  };

  const syncFromElement = () => {
    if (video.videoWidth <= 0 || video.videoHeight <= 0) return;
    if (video.videoHeight === lastEmittedHeight && selectedIndex === -1 && !startingLock) return;
    const matched = matchVariant(variants, video.videoWidth, video.videoHeight);
    if (!matched) return;
    lastEmittedHeight = video.videoHeight;
    const index = variants.indexOf(matched);
    emitLevelSwitched(video, {
      height: matched.height ?? video.videoHeight,
      bitrate: matched.averageBandwidth ?? matched.bandwidth,
      levelIndex: selectedIndex === -1 ? index : selectedIndex,
      auto: selectedIndex === -1 || startingLock,
    });
  };

  const cancelHandoff = () => {
    if (handoffTimer !== null) {
      clearTimeout(handoffTimer);
      handoffTimer = null;
    }
  };

  const doHandoff = () => {
    if (handoffDone || destroyed) return;
    handoffDone = true;
    startingLock = false;
    cancelHandoff();
    selectedIndex = -1;
    lastEmittedHeight = 0;
    const restoreTime = Number.isFinite(video.currentTime) ? video.currentTime : null;
    applySource(manifestUrl, restoreTime);
    emitLevels(video, handle.getLevels());
  };

  const scheduleHandoff = () => {
    cancelHandoff();
    const began = Date.now();
    const tick = () => {
      handoffTimer = null;
      if (destroyed || handoffDone || !startingLock) return;
      // Paused = glitch-free swap moment. Otherwise wait for a healthy
      // buffer plus a few seconds of smooth playback; force handover at
      // 30s so Auto always engages even on a stalled start.
      if (video.paused || forwardBuffer() > 10) {
        if (video.paused || Date.now() - began > 6000) {
          doHandoff();
          return;
        }
      }
      if (Date.now() - began > 30000) {
        doHandoff();
        return;
      }
      handoffTimer = setTimeout(tick, 2000);
    };
    handoffTimer = setTimeout(tick, 2000);
  };

  const loadVariants = (attempt: number) => {
    // Seed variants were parsed up front; only re-fetch when empty.
    if (variants.length > 0) {
      emitLevels(video, handle.getLevels());
      syncFromElement();
      return;
    }
    void fetch(manifestUrl, { cache: "no-store" })
      .then((response) => (response.ok ? response.text() : ""))
      .then((text) => {
        if (destroyed || !text) {
          if (!destroyed && attempt < 2) later(() => loadVariants(attempt + 1), 2000);
          return;
        }
        variants = parseMasterPlaylist(text, manifestUrl);
        if (family) {
          const filtered = variants.filter((v) => matchesFamily(family, v.codecs ?? undefined));
          if (filtered.length > 0) variants = filtered;
        }
        emitLevels(video, handle.getLevels());
        syncFromElement();
      })
      .catch(() => {
        if (!destroyed && attempt < 2) later(() => loadVariants(attempt + 1), 2000);
      });
  };

  const handle: PlaybackHandle = {
    engine: "native",
    engineLabel,
    setQualityLevel(index: number) {
      // Any manual choice cancels the starting lock + handoff.
      startingLock = false;
      handoffDone = true;
      cancelHandoff();
      selectedIndex = index;
      lastEmittedHeight = 0;
      const restoreTime = Number.isFinite(video.currentTime) ? video.currentTime : null;
      if (index < 0 || !variants[index]) {
        applySource(manifestUrl, restoreTime);
        return;
      }
      applySource(variants[index].uri, restoreTime);
    },
    getQualityLevel() {
      return selectedIndex;
    },
    getLevels() {
      return toQualityLevels(
        variants.map((variant) => ({
          height: variant.height,
          width: variant.width,
          bitrate: variant.averageBandwidth ?? variant.bandwidth,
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
      const auto = selectedIndex < 0 || startingLock;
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
        audioTrack: null,
        frameRate: matched?.frameRate ?? null,
        width: matched?.width ?? (video.videoWidth > 0 ? video.videoWidth : null),
        height: matched?.height ?? (video.videoHeight > 0 ? video.videoHeight : null),
        videoRange: matched?.videoRange ?? null,
        supplementalCodecs: matched?.supplementalCodecs ?? null,
        variantUri: selectedIndex >= 0 ? matched?.uri ?? manifestUrl : manifestUrl,
        droppedFrames: null,
        decodedFrames: null,
      };
    },
    destroy() {
      destroyed = true;
      video.pause();
      video.removeAttribute("src");
      video.load();
    },
  };

  setPlaybackHandle(video, handle);
  emitEngine(video, engineLabel);
  if (startIndex > 0 && variants[startIndex]) {
    // Open on the probed rung immediately, then hand over to the master
    // for full native ABR once playback is smooth.
    startingLock = true;
    selectedIndex = startIndex;
    applySource(variants[startIndex].uri, null);
    scheduleHandoff();
  } else {
    applySource(manifestUrl, null);
  }
  loadVariants(0);

  video.addEventListener("loadedmetadata", syncFromElement);
  video.addEventListener("resize", syncFromElement);

  return () => {
    cancelHandoff();
    video.removeEventListener("loadedmetadata", syncFromElement);
    video.removeEventListener("resize", syncFromElement);
    handle.destroy();
    clearPlaybackHandle(video);
  };
}

export async function attachHls(
  video: HTMLVideoElement,
  manifestUrl: string,
  capability: BrowserCapability,
  family: MediaFamily | null = null,
): Promise<() => void> {
  // Probe the master BEFORE attaching so both engines open on the right
  // rung instead of the bottom one.
  let seed: ParsedVariant[] = [];
  try {
    const response = await fetch(manifestUrl, { cache: "no-store" });
    if (response.ok) {
      const text = await response.text();
      seed = parseMasterPlaylist(text, manifestUrl);
      if (family) {
        const filtered = seed.filter((v) => matchesFamily(family, v.codecs ?? undefined));
        if (filtered.length > 0) seed = filtered;
      }
    }
  } catch {
    seed = [];
  }
  const startIndex = probeStartIndex(seed, assetIdFromManifest(manifestUrl));
  if (shouldUseHlsJs(capability, family)) {
    return attachHlsJs(video, manifestUrl, family, startIndex);
  }
  if (capability.nativeHls) {
    return attachNativeHls(video, manifestUrl, family, seed, startIndex);
  }
  throw new Error("This browser cannot play the verified HLS media family");
}
