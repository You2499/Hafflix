"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence } from "framer-motion";
import { PlaybackManager } from "@/core/playback/PlaybackManager";
import {
  getPlaybackHandle,
  setCapabilityReport,
  updateCapabilityReport,
} from "@/core/playback/playbackHandle";
import {
  decideFamilySwitch,
  DOWN_BUFFER_S,
  DOWN_EMERGENCY_BUFFER_S,
  UP_BUFFER_S,
} from "@/core/playback/familySwitch";
import {
  parseMasterPlaylist,
} from "@/core/playback/playlist";
import { useMutation, useConvex, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import {
  createPlaybackSessionId,
  fetchWatchProgress,
  getViewerId,
  recordPlaybackTelemetry,
  saveWatchProgress,
} from "@/core/playback/watchState";
import type { BrowserCapability, MediaFamily, PlaybackSource } from "@/types/v3";
import { FAMILY_PREFERENCE, familyDecodable } from "@/core/playback/MediaFamilySelector";
import { getProbedCapability } from "@/lib/capability";
import { PlayerOSD } from "./PlayerOSD";
import type { TimelineMarker } from "./SeekTimeline";
import type { SubtitleTrackOption } from "./SubtitleMenu";
import type { QualityLevel } from "./QualityMenu";
import { SubtitleOverlay } from "./SubtitleOverlay";
import { StatsForNerds } from "./StatsForNerds";
import { PostPlaybackOutro } from "./PostPlaybackOutro";
import { Maximize2 } from "lucide-react";
import { useAdaptiveTint } from "@/hooks/useAdaptiveTint";
import { useLiveStatsPublish } from "@/hooks/useLiveStatsPublish";

const SAVE_INTERVAL_SECONDS = 20;

// Quality levels are unknown until the manifest is parsed and the real
// rung list arrives via the "hls-levels" event. The menu shows Auto-only
// until then — never placeholder bitrates (a previous fallback ladder
// overstated low rungs 2-3x vs real HEVC manifests).

export function PlayerShell({
  source,
  preview,
  initialPositionSeconds,
  seekToSeconds,
  onPreviewClose,
  previewMarkers,
  onPreviewCapture,
  showStingerCapture,
  playbackTicket,
}: {
  source: PlaybackSource;
  /**
   * Preview mode (admin credit marking): the full engine, ABR, OSD,
   * subtitles and quality menu — but zero persistence surface. No
   * progress writes (Convex or local), no telemetry, no unload beacons,
   * no body scroll lock, no resume hydration; starts at
   * initialPositionSeconds instead. Scrubbing a preview can never pollute
   * Continue Watching or viewing history.
   */
  preview?: boolean;
  initialPositionSeconds?: number | null;
  /** Imperative seek target from parent (e.g. clicking Suggested button). */
  seekToSeconds?: number | null;
  onPreviewClose?: () => void;
  /** Seek-bar ticks + in-player capture (admin credit marking only). */
  previewMarkers?: TimelineMarker[];
  onPreviewCapture?: (seconds: number, kind: "credits" | "stinger") => void;
  showStingerCapture?: boolean;
  playbackTicket?: string;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const convex = useConvex();
  const saveProgressMutation = useMutation(api.continueWatching.saveProgress);
  const viewerId = getViewerId();

  const movieDoc = useQuery(
    api.movies.getByAssetId,
    source?.assetId ? { assetId: source.assetId } : "skip",
  );
  // Realtime feature flags (Flags admin tab → quality-menu). Subscribes per
  // profile so an admin toggle applies live mid-playback with no refresh.
  // Unresolved (loading) → false: the quality button stays hidden until
  // the server confirms it is on.
  const flagValues = useQuery(api.featureFlags.resolve, { userId: viewerId, keys: ["quality-menu"] });
  const qualityMenuEnabled = flagValues?.["quality-menu"] ?? false;
  const creditsStart =
    movieDoc?.creditsStart ??
    source?.creditsStartSeconds ??
    (source as { creditsStart?: number | null } | undefined)?.creditsStart ??
    null;
  const postCreditStingers =
    movieDoc?.postCreditStingers ??
    (source?.postCreditStingers as Array<{ start: number; end?: number }> | undefined) ??
    null;

  // Determine last stinger boundary
  const validStingers = useMemo(() => {
    return (postCreditStingers ?? [])
      .filter((s) => typeof s.start === "number" && Number.isFinite(s.start) && s.start >= 0)
      .sort((a, b) => a.start - b.start);
  }, [postCreditStingers]);
  const lastStinger = validStingers.length > 0 ? validStingers[validStingers.length - 1] : null;
  const lastStingerEnd = lastStinger ? (lastStinger.end ?? (lastStinger.start + 30)) : null;

  // Completion trigger boundary:
  // 1. If movie has stingers, outro triggers after the last stinger ends.
  // 2. If movie has no stingers, outro triggers as soon as credits start ("take the credit time").
  // 3. Fallback: triggers on natural video end (onEnded).
  const completionTriggerTime = useMemo(() => {
    if (lastStingerEnd !== null) {
      return lastStingerEnd;
    }
    if (typeof creditsStart === "number" && Number.isFinite(creditsStart) && creditsStart > 0) {
      return creditsStart;
    }
    return null;
  }, [lastStingerEnd, creditsStart]);

  const [isCompleted, setIsCompleted] = useState(false);
  const isCompletingRef = useRef(false);
  const expandedByViewerRef = useRef(false);
  const completionTriggerTimeRef = useRef<number | null>(completionTriggerTime);
  completionTriggerTimeRef.current = completionTriggerTime;
  const triggerCompletionRef = useRef<() => void>(() => {});
  const mainContainerRef = useRef<HTMLElement | null>(null);

  const coverUrl =
    movieDoc?.backdropUrl ||
    source.backdropUrl ||
    movieDoc?.posterUrl ||
    source.posterUrl ||
    null;
  const clientTint = useAdaptiveTint(coverUrl);
  const effectiveTint =
    movieDoc?.backdropTint ||
    movieDoc?.posterTint ||
    movieDoc?.tintColor ||
    clientTint ||
    null;

  // Prewarm outro images during playback so they decode with 0ms delay on completion
  useEffect(() => {
    if (typeof window === "undefined") return;
    const cover = movieDoc?.backdropUrl || source.backdropUrl || movieDoc?.posterUrl || source.posterUrl;
    const treatment =
      movieDoc?.titleTreatmentUrl && !movieDoc.titleTreatmentUrl.startsWith("/api/v3/assets/")
        ? movieDoc.titleTreatmentUrl
        : source?.assetId
          ? `/media/${source.assetId}/title-treatment.png`
          : null;
    if (cover) {
      const img = new window.Image();
      img.src = cover;
    }
    if (treatment) {
      const img = new window.Image();
      img.src = treatment;
    }
  }, [movieDoc, source]);

  // Reactive trigger: if the playhead is already at/past completionTriggerTime when metadata loads
  useEffect(() => {
    if (preview || isCompleted || isCompletingRef.current || expandedByViewerRef.current) return;
    const video = videoRef.current;
    if (!video) return;
    if (
      completionTriggerTime !== null &&
      video.currentTime >= completionTriggerTime &&
      video.currentTime > 0
    ) {
      triggerCompletionRef.current();
    }
  }, [completionTriggerTime, isCompleted, preview]);

  // Live element state — children receive a real element, never a stale null.
  // videoRef.current is null during first render, so mirror it into state.
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  // Pending one-shot metadata listener (switchToFamily / manual attach):
  // component-level so every path shares one cell; removed on replace +
  // unmount so stale playhead closures can never fire on later metadata.
  const pendingReadyRef = useRef<(() => void) | null>(null);
  const [mode, setMode] = useState("Detecting playback capability…");
  const [isPlaying, setIsPlaying] = useState(false);
  // Admin troubleshooting pulls: stream Stats-for-Nerds snapshots only while
  // an admin pull session is live (hook no-ops otherwise — zero traffic).
  useLiveStatsPublish(viewerId, videoRef, isPlaying);
  const [isOsdVisible, setIsOsdVisible] = useState(true);
  const [showStats, setShowStats] = useState(false);
  // Autoplay recovery: the click gesture usually decays during navigation +
  // manifest fetch, so unmuted play() may be policy-blocked. Track it so a
  // blocked start shows an explanation + one-tap recovery instead of a
  // silently dead first frame.
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [mutedAutoplay, setMutedAutoplay] = useState(false);
  // Fatal engine failure (hls.js gave up / native element errored) and
  // stall flag (playing but no data flowing — keep the OSD pinned).
  const [playbackFatal, setPlaybackFatal] = useState(false);
  const [isStalled, setIsStalled] = useState(false);

  // Subtitle state: prefer a full English track over bare index 0 — index
  // 0 is frequently a sparse forced-only track (Mayday: silent 24 min),
  // with full English buried rows deep. Never a forced/SDH/CC row.
  const hasSubtitles =
    (source.subtitles && source.subtitles.length > 0) ||
    source.subtitleUrls.length > 0;
  const preferredSubtitleIndex = (() => {
    const list = source.subtitles ?? [];
    if (list.length === 0) return hasSubtitles ? 0 : -1;
    const full = list.findIndex(
      (t) =>
        /^(en|eng|english)$/i.test((t.language || "").trim()) &&
        !/forced|sdh|cc|commentary/i.test(t.label || ""),
    );
    if (full >= 0) return full;
    const flagged = list.findIndex((t) => t.default);
    return flagged >= 0 ? flagged : 0;
  })();
  const [activeSubtitleIndex, setActiveSubtitleIndex] = useState(
    preferredSubtitleIndex,
  );
  const [subtitleOffsetMs, setSubtitleOffsetMs] = useState(0);

  // Quality state: live levels arrive via hls-levels and feed the menu
  // map (see onHlsLevels); the grouped menu itself reads familyLevels.
  // Manual lock across families (null = Auto). Selecting a rung in another
  // family re-attaches that manifest, then pins the rung — this is how
  // 720p (H.264-only) is reachable on demand from an HEVC stream.
  const [lockedQuality, setLockedQuality] = useState<{
    family: MediaFamily;
    index: number;
  } | null>(null);
  // Pending manual pick: spinner in the menu until a LEVEL_SWITCHED lands
  // or 30s pass (native advisory + deep buffer can legitimately delay the
  // commit; hls.js manual path now jumps immediately with a spin). Without
  // this, slow-but-working switches read as dead clicks.
  const [pendingLevel, setPendingLevel] = useState<{
    family: MediaFamily;
    index: number;
  } | null>(null);
  const pendingTimerRef = useRef<number | null>(null);
  // Manual intent that arrived with no engine attached yet (attach window):
  // flushed once hls-levels arrives instead of dropped silently.
  const pendingIntentRef = useRef<{ family: MediaFamily; index: number } | null>(null);
  useEffect(() => {
    if (!pendingLevel) return;
    if (pendingTimerRef.current) window.clearTimeout(pendingTimerRef.current);
    pendingTimerRef.current = window.setTimeout(() => {
      setPendingLevel(null);
      pendingTimerRef.current = null;
    }, 30_000);
    return () => {
      if (pendingTimerRef.current) {
        window.clearTimeout(pendingTimerRef.current);
        pendingTimerRef.current = null;
      }
    };
  }, [pendingLevel]);
  const [family, setFamily] = useState<MediaFamily | null>(null);
  // Every published rung per family, parsed from each master playlist once
  // per title. Powers the grouped quality menu; live levels for the
  // attached family still arrive via the hls-levels event.
  const [familyLevels, setFamilyLevels] = useState<Record<string, QualityLevel[]>>({});
  // Capability snapshot shared with the cross-family switch below (the
  // effect-local capabilityRef is unreachable from event handlers).
  const capabilityStore = useRef<BrowserCapability | null>(null);

  // Pre-parse every published family manifest once per title so the
  // quality menu can list all rungs (720p lives on H.264 only). Failures
  // leave that family out of the menu; the attached family's live levels
  // still arrive via hls-levels.
  useEffect(() => {
    let cancelled = false;
    // One controller per family fetch: a hanging tunnel master must die
    // with the title change, not survive it.
    const controllers = new Map<string, AbortController>();
    const entries = Object.entries(source.mediaFamilyManifests) as Array<[MediaFamily, string]>;
    void Promise.all(
      entries.map(async ([fam, url]) => {
        if (!url) return;
        const controller = new AbortController();
        controllers.set(url, controller);
        const timeout = window.setTimeout(() => controller.abort(), 8000);
        try {
          const res = await fetch(url, { cache: "no-store", signal: controller.signal });
          if (!res.ok || cancelled) return;
          const variants = parseMasterPlaylist(await res.text(), url);
          if (cancelled || variants.length === 0) return;
          const levels: QualityLevel[] = variants.map((v, i) => ({
            index: i,
            height: v.height ?? 0,
            width: v.width ?? undefined,
            bitrate: v.bandwidth ?? undefined,
            averageBitrate: v.averageBandwidth ?? null,
            name: v.name ?? `${v.height ?? 0}p`,
          }));
          if (!cancelled) {
            setFamilyLevels((prev) => ({ ...prev, [fam]: levels }));
          }
        } catch {
          // Family simply missing from the menu.
        } finally {
          window.clearTimeout(timeout);
        }
      }),
    );
    return () => {
      cancelled = true;
      for (const controller of controllers.values()) controller.abort();
    };
  }, [source]);

  const attachVideoRef = useCallback((el: HTMLVideoElement | null) => {
    videoRef.current = el;
    setVideoEl(el);
  }, []);

  // Watch page never scrolls: lock the document for the whole playback
  // session so iPhone/iPad/Android can't rubber-band or scroll behind
  // inline or fullscreen video. Restored on unmount.
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    const prevOverscroll = document.documentElement.style.overscrollBehavior;
    // Preview overlays manage their own scroll context — never steal the
    // admin page's scroll.
    if (preview) return;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overscrollBehavior = "none";
    return () => {
      document.body.style.overflow = prevOverflow;
      document.documentElement.style.overscrollBehavior = prevOverscroll;
    };
  }, [preview]);

  // Imperative seek target from parent (e.g. clicking Suggested button)
  useEffect(() => {
    if (seekToSeconds == null || !Number.isFinite(seekToSeconds) || seekToSeconds < 0) return;
    const video = videoRef.current;
    if (!video) return;
    const applySeek = () => {
      try {
        video.currentTime = seekToSeconds;
      } catch {
        // ignore
      }
    };
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
      applySeek();
    } else {
      video.addEventListener("loadedmetadata", applySeek, { once: true });
    }
  }, [seekToSeconds]);

  useEffect(() => {
    let disposed = false;
    let resumePosition: number | null = null;
    let lastSavedPosition = -Infinity;
    let lastSavedEnded = false;
    let hydrated = false;

    const video = videoRef.current;
    if (!video) return;
    const manager = PlaybackManager.instance();
    const sessionId = createPlaybackSessionId();
    const currentTicket =
      playbackTicket ??
      (() => {
        try {
          if (typeof sessionStorage !== "undefined") {
            return sessionStorage.getItem(`hafflix_ticket_${source.assetId}`) ?? undefined;
          }
        } catch {
          // ignore
        }
        return undefined;
      })();
    // Demotion state lives in refs (not state) so the fatal handler always
    // sees the current family without re-subscribing listeners.
    const capabilityRef: { current: BrowserCapability | null } = { current: null };
    const familyRef: { current: MediaFamily | null } = { current: null };
    const demotedRef: { current: MediaFamily[] } = { current: [] };
    const switchSucceededRef: { current: boolean } = { current: false };
    const lastSwitchAtRef: { current: number } = { current: Date.now() };
    const switchInFlightRef: { current: boolean } = { current: false };
    const autoSwitchCountRef: { current: number } = { current: 0 };

    const telemetry = (event: string) => {
      if (preview) return;
      void recordPlaybackTelemetry(
        source.assetId,
        sessionId,
        event,
        Number.isFinite(video.currentTime) ? video.currentTime : null,
      ).catch(() => undefined);
    };

    const persist = (force = false) => {
      // Preview mode never writes: no Convex save, no local row, no beacon.
      if (preview) return;
      if (!hydrated) return; // Never overwrite prior progress before hydration
      if (!Number.isFinite(video.duration) || video.duration <= 0) return;
      // Never clobber a real row with a ~zero position: opening then
      // immediately closing a title (autoplay blocked, bounce) must not
      // erase existing progress. The list endpoint ignores <=30s anyway.
      if (!video.ended && video.currentTime < 1) return;
      if (!force && video.currentTime - lastSavedPosition < SAVE_INTERVAL_SECONDS) return;
      // No-op guard: a paused (or stalled) player re-fires the interval with
      // an identical playhead — skip the Convex + backend writes entirely.
      // Explicit force saves (pause/seek/ended/unload) always go through.
      if (
        !force &&
        Math.abs(video.currentTime - lastSavedPosition) < 2 &&
        video.ended === lastSavedEnded
      )
        return;
      lastSavedPosition = video.currentTime;
      lastSavedEnded = video.ended;

      // 1. Convex reactive save: timestamp and full movie metadata snapshot
      void saveProgressMutation({
        userId: viewerId,
        assetId: source.assetId,
        position_seconds: video.currentTime,
        duration_seconds: video.duration,
        completed: video.ended,
        movie: {
          title: source.title,
          posterUrl: source.posterUrl ?? undefined,
          backdropUrl: source.backdropUrl ?? undefined,
          releaseYear: source.releaseYear ?? undefined,
          runtimeMin: source.runtimeMin ?? Math.round(video.duration / 60),
          synopsis: source.synopsis ?? undefined,
        },
      }).catch(() => undefined);

      // 2. Local fallback/dual-write
      void saveWatchProgress(
        source.assetId,
        video.currentTime,
        video.duration,
        video.ended,
      ).catch(() => undefined);
    };

    const sendBeaconProgress = () => {
      if (!hydrated || !video || video.currentTime < 1 || !Number.isFinite(video.duration)) return;
      const payload = JSON.stringify({
        userId: viewerId,
        assetId: source.assetId,
        position_seconds: video.currentTime,
        duration_seconds: video.duration,
        completed: video.ended,
        movie: {
          title: source.title,
          posterUrl: source.posterUrl ?? undefined,
          backdropUrl: source.backdropUrl ?? undefined,
          releaseYear: source.releaseYear ?? undefined,
          runtimeMin: source.runtimeMin ?? Math.round(video.duration / 60),
          synopsis: source.synopsis ?? undefined,
        },
      });

      try {
        const endpoint = "/api/progress";
        if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
          const blob = new Blob([payload], { type: "application/json" });
          navigator.sendBeacon(endpoint, blob);
        } else {
          void fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: payload,
            keepalive: true,
          }).catch(() => undefined);
        }
      } catch {
        // Safe fallback — ignore privacy blocker interventions
      }
    };

    if (!preview) {
      window.addEventListener("beforeunload", sendBeaconProgress);
      window.addEventListener("pagehide", sendBeaconProgress);
    }

    const onLoadedMetadata = () => {
      if (resumePosition !== null && video.duration > 0) {
        if (resumePosition < video.duration - 1) {
          video.currentTime = resumePosition;
        }
        resumePosition = null;
      }
    };

    const lastAdvanceRef: { current: number } = { current: -1 };
    const triggerCompletion = () => {
      if (isCompletingRef.current || expandedByViewerRef.current) return;
      isCompletingRef.current = true;

      // On iOS native presentation (AVPlayerViewController on iPhone), exit native
      // video presentation so that the webpage and outro overlay can show.
      const vid = video as HTMLVideoElement & {
        webkitDisplayingFullscreen?: boolean;
        webkitExitFullscreen?: () => void;
      };
      if (vid?.webkitDisplayingFullscreen) {
        try {
          vid.webkitExitFullscreen?.();
        } catch {
          // ignore
        }
      }

      // If an isolated descendant was placed in fullscreen (instead of root <main>),
      // promote fullscreen to <main> so that both the corner video and outro remain
      // seamlessly in fullscreen without an abrupt OS Space transition.
      const doc = typeof document !== "undefined" ? document : null;
      const currentFs =
        doc?.fullscreenElement ||
        (doc as (Document & { webkitFullscreenElement?: Element | null }) | null)?.webkitFullscreenElement;
      const mainEl =
        mainContainerRef.current ||
        (typeof document !== "undefined" ? (document.querySelector("main") as HTMLElement | null) : null);

      if (currentFs && mainEl && currentFs !== mainEl && !currentFs.contains(mainEl)) {
        try {
          const req = mainEl.requestFullscreen() as unknown;
          if (req instanceof Promise) void req.catch(() => {});
        } catch {
          // ignore
        }
      }

      setIsCompleted(true);
    };
    triggerCompletionRef.current = triggerCompletion;

    const onTimeUpdate = () => {
      persist();
      // Ground truth: time advancing means data is flowing — a stuck
      // 'waiting' (common on iPad native HLS after seeks) must not pin
      // the buffering pill + OSD forever.
      try {
        if (video.currentTime !== lastAdvanceRef.current) {
          lastAdvanceRef.current = video.currentTime;
          setIsStalled(false);
        }
      } catch {
        // ignore — progress tracking is best-effort
      }
      if (!preview) {
        const triggerTime = completionTriggerTimeRef.current;
        if (triggerTime !== null && video.currentTime >= triggerTime) {
          triggerCompletion();
        }
      }
    };
    const onPlay = () => {
      setIsPlaying(true);
      // NOTE: do NOT clear autoplayBlocked here — 'play' fires before any
      // data flows, and a brief play-then-stall would hide the recovery
      // pill while stranded paused. 'playing' below is the real signal.
      telemetry("play");
    };
    const onPlaying = () => {
      // Data is flowing — any earlier block is genuinely resolved.
      setIsPlaying(true);
      setIsStalled(false);
      setAutoplayBlocked(false);
    };
    const onWaiting = () => {
      // iPad native HLS fires spurious 'waiting' on seeks even with a
      // healthy buffer — only pin the stall UI when truly starved.
      // Never fight an active seek: play() during a seek-stall diverges
      // audio/video priming (seek race). Stall UI still shows; autoplay
      // retry waits for seeked/canplay.
      try {
        if (!video.paused && video.readyState >= 3) return;
        if (video.seeking) {
          setIsStalled(true);
          return;
        }
      } catch {
        // fall through — assume genuine stall if state is unreadable
      }
      setIsStalled(true);
      attemptAutoplay();
    };
    const onPause = () => {
      setIsPlaying(false);
      persist(true);
      telemetry("pause");
    };
    // Seek grace for the bandwidth watcher: post-seek video.buffered is
    // 2+ ranges (pre-seek tail + post-seek head) and single-range readers
    // report 0 until the new head attaches. Without a grace window the
    // watcher fires an emergency family teardown mid-seek — the worst
    // moment. Tracked here so bandwidthTick can stand down.
    const lastSeekAtRef: { current: number } = { current: 0 };
    const onSeekingGrace = () => {
      lastSeekAtRef.current = Date.now();
      telemetry("seeking");
    };
    const onSeekedGrace = () => {
      lastSeekAtRef.current = Date.now();
      persist(true);
      const triggerTime = completionTriggerTimeRef.current;
      if (
        triggerTime !== null &&
        video.currentTime < triggerTime &&
        !video.ended
      ) {
        isCompletingRef.current = false;
        setIsCompleted(false);
      }
    };
    const onEnded = () => {
      setIsPlaying(false);
      if (!preview) {
        triggerCompletion();
      }
      persist(true);
      telemetry("ended");
    };
    const onVolumeChange = () => {
      // Viewer restored sound themselves — the muted-autoplay pill is done.
      if (!video.muted) setMutedAutoplay(false);
    };

    const onHlsLevels = (e: Event) => {
      const custom = e as CustomEvent<{ levels: QualityLevel[] }>;
      if (!custom.detail?.levels) return;
      // Seed the menu map: upfront pre-parse plus these live levels cover
      // every family section (pre-parse wins when both exist).
      const fam = familyRef.current;
      if (fam) {
        setFamilyLevels((prev) =>
          prev[fam]?.length ? prev : { ...prev, [fam]: custom.detail.levels },
        );
      }
      // Flush a manual intent queued while the handle was missing
      // (attach window): the engine exists now, so apply it once.
      const queued = pendingIntentRef.current;
      if (queued) {
        pendingIntentRef.current = null;
        const handle = getPlaybackHandle(video);
        if (handle) {
          handle.setQualityLevel(resolveEngineIndex(handle, queued.family, queued.index));
        }
      }
    };
    const onHlsLevelSwitched = (e: Event) => {
      const custom = e as CustomEvent<{ height: number; width?: number; bitrate: number; levelIndex: number; auto: boolean }>;
      if (custom.detail) {
        // No toast: quality changes apply silently. (Removed: every auto
        // shift re-rendered the shell + armed a 3.2s timer.)
        // A landed switch clears any pending manual spinner. An auto:true
        // landing while a lock is displayed means the engine is not
        // holding the lock (native advisory release) — drop the checkmark
        // honestly instead of showing a fake lock.
        setPendingLevel(null);
        if (custom.detail.auto) setLockedQuality(null);
      }
    };

    video.addEventListener("loadedmetadata", onLoadedMetadata);
    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("seeking", onSeekingGrace);
    video.addEventListener("seeked", onSeekedGrace);
    video.addEventListener("ended", onEnded);
    video.addEventListener("volumechange", onVolumeChange);
    const onPlaybackFatal = () => {
      if (disposed) return;
      // Bounded auto-demotion BEFORE surfacing fatal: step down to the next
      // lower available family (HDR → SDR-HEVC → H.264) and re-attach at the
      // saved playhead, so a wrong initial pick degrades instead of dying.
      // Exhaustion falls through to the retry UI below.
      void demoteAndReattach();
    };
    video.addEventListener("playback-fatal", onPlaybackFatal);

    const onPlaybackAuthExpired = () => {
      disposed = true;
      try {
        video.pause();
      } catch {
        // ignore
      }
      manager.detach(video);
    };
    video.addEventListener("playback-auth-expired", onPlaybackAuthExpired);

    // Auto-demotion ladder: families below the current one in preference
    // order, restricted to manifests this title actually published. Bounded
    // to 2 demotions per mount — beyond that the failure is not the family.
    const demoteAndReattach = async (): Promise<void> => {
      const capability = capabilityRef.current;
      const current = familyRef.current;
      if (!capability || demotedRef.current.length >= 2) {
        setPlaybackFatal(true);
        setMode("Playback unavailable");
        telemetry("fatal");
        return;
      }
      const available = Object.keys(
        source.mediaFamilyManifests,
      ) as MediaFamily[];
      const rankOf = (family: MediaFamily | null): number =>
        family ? FAMILY_PREFERENCE.indexOf(family) : Number.MAX_SAFE_INTEGER;
      // AV1 sits last as legacy-compat (never planned new): a demotion off
      // AV1 must fall back to universal h264-sdr, not declare fatal — there
      // is nothing "cheaper" after last place by rank alone.
      const av1Fallback =
        (current === "av1-hdr10" || current === "av1-sdr") &&
        available.includes("h264-sdr") &&
        !demotedRef.current.includes("h264-sdr")
          ? ("h264-sdr" as MediaFamily)
          : null;
      const next =
        av1Fallback ??
        FAMILY_PREFERENCE.filter(
          (candidate) =>
            available.includes(candidate) &&
            !demotedRef.current.includes(candidate) &&
            rankOf(candidate) > rankOf(current),
        )[0];
      if (!next) {
        setPlaybackFatal(true);
        setMode("Playback unavailable");
        telemetry("fatal");
        return;
      }
      await switchToFamily(next, `demote:${next}`).catch(() => undefined);
      if (!disposed && !switchSucceededRef.current) {
        // Recursive tail: one more rung down, or the retry UI.
        await demoteAndReattach();
      }
    };

    // Shared re-attach core: detach, attach the target family, restore
    // playhead + playing state, update mode. Used by fatal demotion AND
    // bandwidth switching. Sets switchSucceededRef for the caller's flow.
    const switchToFamily = async (next: MediaFamily, reason: string): Promise<void> => {
      const capability = capabilityRef.current;
      // Throw (not silent return): actuateSwitch spends budget only on
      // success, and a capability-less no-op must not count as a switch.
      if (!capability) throw new Error("switch without capability snapshot");
      switchSucceededRef.current = false;
      // Fatal-demotion budget tracks genuine decode failures only —
      // routine bandwidth switches must never consume it (two routine
      // switches used to exhaust fatal recovery for the whole mount).
      if (reason.startsWith("demote:")) {
        demotedRef.current = [...demotedRef.current, next];
      }
      const playhead = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      const wasPlaying = !video.paused;
      setMode(`Trying ${next}…`);
      telemetry(reason);
      try {
        const family = await manager.attach(video, source, capability, next, currentTicket);
        if (disposed) return;
        if (!family) throw new Error("re-attach returned no family");
        familyRef.current = family;
        setFamily(family);
        setPlaybackFatal(false);
        lastSwitchAtRef.current = Date.now();
        updateCapabilityReport(video, {
          family,
          demoted: [...demotedRef.current],
        });
        setMode(`${capability.modeLabel} · ${family}`);
        // Tracked (not {once:true} fire-and-forget): a stacked onReady from
        // a prior switch must never fire on the next title's metadata with
        // a stale playhead closure, and never survive unmount.
        if (pendingReadyRef.current) {
          video.removeEventListener("loadedmetadata", pendingReadyRef.current);
          pendingReadyRef.current = null;
        }
        const onReady = () => {
          video.removeEventListener("loadedmetadata", onReady);
          if (pendingReadyRef.current === onReady) pendingReadyRef.current = null;
          if (playhead > 1) {
            try {
              video.currentTime = playhead;
            } catch {
              // seek applied when ready
            }
          }
          if (wasPlaying) {
            void video.play().catch(() => undefined);
          }
        };
        if (video.readyState >= 1) {
          onReady();
        } else {
          pendingReadyRef.current = onReady;
          video.addEventListener("loadedmetadata", onReady);
        }
        switchSucceededRef.current = true;
      } catch {
        if (disposed) return;
        throw new Error(`switch to ${next} failed`);
      }
    };
    video.addEventListener("hls-levels", onHlsLevels);
    video.addEventListener("hls-level-switched", onHlsLevelSwitched);
    video.addEventListener("playing", onPlaying);

    // Buffer-only cross-family watcher (1s tick): hls.js ABR only adapts
    // WITHIN one codec, so a family the network can't afford would stall
    // instead of stepping cheaper (and a rich family is never reached
    // upward). Rules — <4s: step down NOW (stall protector); 4–10s: step
    // down only if falling across 3 straight 1s samples with no fragment
    // appended (segment lumpiness alone must not fake a stall); 10–16s:
    // dead zone, hold; >16s: step up after 3 confirmations spaced ≥5s apart
    // and no switch of any kind in the last 45s. Manual locks, pauses,
    // fatal UI, in-flight switches, the cooldown and the lifetime budget
    // all stand the watcher down. Trend + confirmation state lives in refs
    // below; the pure thresholds live in decideFamilySwitch.
    const trendRef: { current: { at: number; buffer: number; end: number }[] } = { current: [] };
    const upConfirmRef: { current: { count: number; at: number } } = { current: { count: 0, at: 0 } };
    const readForwardBuffer = (): { buffer: number; end: number } => {
      try {
        const ct = video.currentTime;
        for (let i = 0; i < video.buffered.length; i += 1) {
          if (video.buffered.start(i) <= ct && video.buffered.end(i) >= ct) {
            return { buffer: video.buffered.end(i) - ct, end: video.buffered.end(i) };
          }
        }
      } catch {
        // ignore — treated as empty buffer below
      }
      return { buffer: 0, end: 0 };
    };
    const bandwidthTick = async (): Promise<void> => {
      if (disposed || switchInFlightRef.current) return;
      // Single-family titles (pure HEVC) adapt seamlessly within Hls.js
      // ABR — stand down cross-family interval polling completely.
      const availableFamilies = Object.keys(source.mediaFamilyManifests) as MediaFamily[];
      if (availableFamilies.length <= 1) return;

      const current = familyRef.current;
      const handle = getPlaybackHandle(video);
      const snap = handle?.getSnapshot() ?? null;
      // Manual quality lock: the viewer chose; never second-guess.
      if (!current || video.paused || (snap && !snap.autoEnabled)) {
        trendRef.current = [];
        upConfirmRef.current = { count: 0, at: 0 };
        return;
      }
      // Seek grace: post-seek buffered is multi-range and single-range
      // readers report 0 until the new head attaches. Never tear down
      // the engine in the 3s after any seeking/seeked event, and never
      // while the element reports seeking (native seek stalls report
      // waiting with healthy buffer — autoplay below also stands down).
      try {
        if (video.seeking) {
          trendRef.current = [];
          return;
        }
      } catch {
        // ignore — fall through to time-based grace
      }
      if (Date.now() - lastSeekAtRef.current < 3000) {
        trendRef.current = [];
        upConfirmRef.current = { count: 0, at: 0 };
        return;
      }
      // Lifetime budget caps everything (even emergencies — infinite
      // teardowns are worse than one stall). The 45s cooldown is checked
      // per path below: gray/up honor it, emergency bypasses it.
      if (autoSwitchCountRef.current >= 4) return;
      // NOTE: cooldown/budget checked again at actuation; emergency (<4s)
      // bypasses the cooldown but never the lifetime budget.
      const { buffer: forwardBufferS, end: rangeEnd } = readForwardBuffer();
      const now = Date.now();
      const available = (Object.keys(source.mediaFamilyManifests) as MediaFamily[]);
      const proven = capabilityStore.current;
      const orderedAvailable = FAMILY_PREFERENCE.filter(
        (f) => available.includes(f) && (!proven || familyDecodable(proven, f)),
      );
      const decide = () =>
        decideFamilySwitch({ current, orderedAvailable, forwardBufferS });

      // Emergency floor: stalling now is worse than any re-attach cost —
      // but still rate-limited (10s cooldown) and evidence-backed (falling
      // trend, see below), or startup would burn all 4 lifetime teardowns
      // in 4 seconds resetting a zero buffer over and over.
      if (forwardBufferS < DOWN_EMERGENCY_BUFFER_S) {
        if (autoSwitchCountRef.current >= 4) return;
        if (Date.now() - lastSwitchAtRef.current < 10_000) return;
        const target = decide();
        if (!target || disposed || switchInFlightRef.current) return;
        trendRef.current = [];
        upConfirmRef.current = { count: 0, at: 0 };
        await actuateSwitch(target);
        return;
      }
      // Gray zone: falling across 3 straight 1s samples with no append.
      if (forwardBufferS < DOWN_BUFFER_S) {
        upConfirmRef.current = { count: 0, at: 0 };
        let hist = trendRef.current;
        const last = hist[hist.length - 1];
        // Expire stale samples (background-throttled timers arrive minutes
        // apart — they are not "3 straight seconds"): restart the trend.
        if (last && now - last.at > 2500) {
          trendRef.current = [{ at: now, buffer: forwardBufferS, end: rangeEnd }];
          return;
        }
        if (last && rangeEnd > last.end + 0.5) {
          // A fragment landed — not a stall, restart the trend.
          trendRef.current = [{ at: now, buffer: forwardBufferS, end: rangeEnd }];
          return;
        }
        hist.push({ at: now, buffer: forwardBufferS, end: rangeEnd });
        while (hist.length > 3) hist.shift();
        // Strictly falling with real magnitude (epsilon + minimum total
        // drop swallows float noise), OR frozen playhead with static buffer
        // (stall with zero advance is falling by definition).
        const frozen = (() => {
          try {
            return video.paused === false && hist.length === 3 &&
              Math.abs(hist[2].buffer - hist[0].buffer) < 0.05 &&
              hist[2].buffer < DOWN_BUFFER_S;
          } catch {
            return false;
          }
        })();
        const falling =
          hist.length === 3 &&
          (frozen ||
            (hist[0].buffer > hist[1].buffer &&
              hist[1].buffer > hist[2].buffer &&
              hist[0].buffer - hist[2].buffer > 0.3));
        if (!falling) return;
        if (Date.now() - lastSwitchAtRef.current < 45_000) return;
        if (autoSwitchCountRef.current >= 4) return;
        const target = decide();
        if (!target || disposed || switchInFlightRef.current) return;
        trendRef.current = [];
        await actuateSwitch(target);
        return;
      }
      // Fat buffer: confirm 3 times, ≥5s apart, then climb one rung.
      trendRef.current = [];
      if (forwardBufferS > UP_BUFFER_S) {
        const confirm = upConfirmRef.current;
        if (now - confirm.at >= 5000) {
          confirm.count += 1;
          confirm.at = now;
        }
        if (confirm.count < 3) return;
        if (Date.now() - lastSwitchAtRef.current < 45_000) return;
        if (autoSwitchCountRef.current >= 4) return;
        const target = decide();
        if (!target || disposed || switchInFlightRef.current) return;
        upConfirmRef.current = { count: 0, at: 0 };
        await actuateSwitch(target);
        return;
      }
      // Dead zone (10–16s): hold. Reset confirmations so a dip restarts them.
      upConfirmRef.current = { count: 0, at: 0 };
    };
    const actuateSwitch = async (target: MediaFamily): Promise<void> => {
      // Stamp the cooldown on ATTEMPT (rate-limits retries even when the
      // attach fails); spend budget only on SUCCESS (failed attempts must
      // not burn the lifetime allowance).
      lastSwitchAtRef.current = Date.now();
      switchInFlightRef.current = true;
      try {
        await switchToFamily(target, `bw-switch:${target}`);
        autoSwitchCountRef.current += 1;
      } catch {
        // Stay on the current family; the next tick re-evaluates unless
        // the auto-switch budget is spent.
      } finally {
        switchInFlightRef.current = false;
      }
    };
    const bandwidthTimer = window.setInterval(() => {
      void bandwidthTick();
    }, 1000);
    // Stall reconciler (iPad fix): 'waiting' can stick on native HLS even
    // while frames advance. Every 1.5s, if the element is playing with a
    // healthy buffer, release a stale stall so the pill + pinned OSD clear.
    const stallTimer = window.setInterval(() => {
      if (disposed) return;
      try {
        if (!video.paused && video.readyState >= 3) setIsStalled(false);
      } catch {
        // ignore — next tick re-evaluates
      }
    }, 1500);

    // Autoplay was requested (?autoplay=1 is set by every Play entry point).
    // The click gesture usually decayed during navigation + manifest fetch,
    // so unmuted play() may be policy-blocked: fall back to muted, retry
    // when media becomes ready, and surface the outcome in state.
    // ?t= carries the link-time resume offset (ResumeRail writes it); the
    // server row stays authoritative and ?t= is only a fallback — UNLESS
    // ?force=1, which explicit jumps (stinger pill) set so the link target
    // wins over any saved row, race-proof and write-independent.
    let autoplayRequested = false;
    let urlResumeAt: number | null = null;
    let forceUrlResume = false;
    try {
      const params = new URLSearchParams(window.location.search);
      autoplayRequested = params.get("autoplay") === "1";
      const t = Number(params.get("t"));
      if (Number.isFinite(t) && t > 0) urlResumeAt = t;
      forceUrlResume = params.get("force") === "1" && urlResumeAt !== null;
    } catch {
      autoplayRequested = false;
    }

    const attemptAutoplay = () => {
      if (disposed || !autoplayRequested || !video.paused) return;
      void video
        .play()
        .then(() => {
          if (!disposed) setAutoplayBlocked(false);
        })
        .catch((err: unknown) => {
          if (disposed) return;
          const name = err instanceof DOMException ? err.name : "Unknown";
          // Interrupted by a source swap / detach — the media-ready retry
          // below gets another chance.
          if (name === "AbortError") return;
          if (name === "NotAllowedError") {
            // Gesture decayed: start muted so the picture still moves,
            // then invite one tap (a real gesture) to restore sound.
            try {
              video.muted = true;
            } catch {
              // ignore — muted assignment cannot fail playback
            }
            void video
              .play()
              .then(() => {
                if (!disposed) {
                  setMutedAutoplay(true);
                  setAutoplayBlocked(false);
                }
              })
              .catch((retryErr: unknown) => {
                if (disposed) return;
                if (
                  retryErr instanceof DOMException &&
                  retryErr.name === "AbortError"
                )
                  return;
                if (!disposed) setAutoplayBlocked(true);
              });
            return;
          }
          // Anything else (NotSupportedError, network failure, stalled
          // engine): surface tap-to-play instead of stranding a paused
          // frame with no explanation.
          setAutoplayBlocked(true);
        });
    };

    // The post-attach attempt fires before first data; retry on every
    // media-ready signal so a slow first fragment can't strand us paused.
    // 'waiting'/'stalled' cover post-seek and recoverMediaError aborts
    // where canplay/loadeddata already fired and won't refire.
    const onMediaReady = () => {
      setIsStalled(false);
      attemptAutoplay();
    };
    video.addEventListener("canplay", onMediaReady);
    video.addEventListener("loadeddata", onMediaReady);
    video.addEventListener("waiting", onWaiting);
    video.addEventListener("stalled", onWaiting);

    // Hydrate watch progress from Convex with 5-second rewind context.
    // Preview mode never hydrates viewer progress (it must not read the
    // admin's own resume point either): start at the requested offset and
    // mark hydrated immediately so nothing is ever gated on a fetch.
    if (preview) {
      hydrated = true;
      const startAt =
        initialPositionSeconds != null && Number.isFinite(initialPositionSeconds)
          ? Math.max(0, initialPositionSeconds)
          : (urlResumeAt ?? null);
      resumePosition = startAt;
      if (resumePosition !== null) {
        if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
          onLoadedMetadata();
        }
      }
    } else if (forceUrlResume && urlResumeAt !== null) {
      // Explicit forced jump (stinger pill): the link target is the intent
      // and wins over any saved row — deterministic regardless of write
      // races or propagation lag. The persist-first writes in the caller
      // keep server state consistent; this keeps playback exact.
      hydrated = true;
      resumePosition = urlResumeAt;
      if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
        onLoadedMetadata();
      }
    } else {
      void convex
        .query(api.continueWatching.getProgress, {
          userId: viewerId,
          assetId: source.assetId,
        })
        .then((progress) => {
          if (disposed) return;
          hydrated = true;
          if (progress && !progress.completed && progress.position_seconds > 0) {
            resumePosition = Math.max(0, Math.floor(progress.position_seconds - 5));
          } else if (urlResumeAt !== null) {
            resumePosition = urlResumeAt;
          }
          if (resumePosition !== null) {
            if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
              onLoadedMetadata();
            }
          }
        })
        .catch(() => {
          if (disposed) return;
          void fetchWatchProgress(source.assetId)
            .then((progress) => {
              if (disposed) return;
              hydrated = true;
              if (progress && !progress.completed && progress.position_seconds > 0) {
                resumePosition = Math.max(0, Math.floor(progress.position_seconds - 5));
              } else if (urlResumeAt !== null) {
                resumePosition = urlResumeAt;
              }
              if (resumePosition !== null) {
                if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
                  onLoadedMetadata();
                }
              }
            })
            .catch(() => {
              if (disposed) return;
              hydrated = true;
              if (urlResumeAt !== null) {
                resumePosition = urlResumeAt;
                if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
                  onLoadedMetadata();
                }
              }
            });
        });
    }

    // Qualify capability through the shared cached probe (bounded — a hung
    // decodingInfo probe must never wedge attach; every surface shares one
    // result so badges and playback never disagree) and attach player.
    void getProbedCapability()
      .then((capability) => {
        setCapabilityReport(video, {
          capability,
          family: null,
          available: Object.keys(source.mediaFamilyManifests) as MediaFamily[],
          startIndex: null,
          demoted: [],
        });
        return manager.attach(video, source, capability, null, currentTicket).then((family) => ({ capability, family }));
      })
      .then(({ capability, family }) => {
        if (disposed) return;
        capabilityRef.current = capability;
        capabilityStore.current = capability;
        familyRef.current = family;
        demotedRef.current = [];
        updateCapabilityReport(video, { family, demoted: [] });
        setMode(family ? `${capability.modeLabel} · ${family}` : capability.modeLabel);
        setFamily(family);
        lastSwitchAtRef.current = Date.now();
        // A viewer who reaches the player came to watch — start immediately
        // instead of idling on a paused first frame.
        attemptAutoplay();
      })
      .catch(() => {
        if (!disposed) setMode("Playback unavailable");
      });

    return () => {
      disposed = true;
      window.clearInterval(bandwidthTimer);
      window.clearInterval(stallTimer);
      if (pendingReadyRef.current) {
        video.removeEventListener("loadedmetadata", pendingReadyRef.current);
        pendingReadyRef.current = null;
      }
      window.removeEventListener("beforeunload", sendBeaconProgress);
      window.removeEventListener("pagehide", sendBeaconProgress);
      persist(true);
      manager.detach(video);
      video.removeEventListener("loadedmetadata", onLoadedMetadata);
      video.removeEventListener("timeupdate", onTimeUpdate);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("stalled", onWaiting);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("seeking", onSeekingGrace);
      video.removeEventListener("seeked", onSeekedGrace);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("volumechange", onVolumeChange);
      video.removeEventListener("canplay", onMediaReady);
      video.removeEventListener("loadeddata", onMediaReady);
      video.removeEventListener("hls-levels", onHlsLevels);
      video.removeEventListener("hls-level-switched", onHlsLevelSwitched);
      video.removeEventListener("playback-fatal", onPlaybackFatal);
      video.removeEventListener("playback-auth-expired", onPlaybackAuthExpired);
    };
  }, [source]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      setAutoplayBlocked(false);
      void video.play().catch((err: unknown) => {
        // Gesture-driven play should succeed; any refusal (no data yet,
        // engine busy) surfaces the tap-to-play hint instead of dying
        // silently. AbortError just means a newer play() superseded this.
        if (err instanceof DOMException && err.name === "AbortError") return;
        setAutoplayBlocked(true);
      });
    } else {
      video.pause();
    }
  };

  const handleUnmute = () => {
    const video = videoRef.current;
    if (!video) return;
    try {
      video.muted = false;
    } catch {
      // ignore — unmute cannot fail playback
    }
    setMutedAutoplay(false);
    if (video.paused) {
      void video.play().catch((err: unknown) => {
        // Still paused with sound restored: keep a recovery affordance.
        // (An AbortError here is a superseded attempt — ignore it.)
        if (err instanceof DOMException && err.name === "AbortError") return;
        setAutoplayBlocked(true);
      });
    }
  };

  // Build subtitle track options
  const subtitleTracks: SubtitleTrackOption[] = (source.subtitles && source.subtitles.length > 0)
    ? source.subtitles.map((track, i) => ({
        index: i,
        label: track.label,
        language: track.language,
        active: activeSubtitleIndex === i,
      }))
    : source.subtitleUrls.map((url, i) => {
        const filename = url.substring(url.lastIndexOf("/") + 1);
        const label = filename
          .replace(".vtt", "")
          .replace("subtitle-", "Track ")
          .replace("track-", "Track ");
        return {
          index: i,
          label,
          language: "en",
          active: activeSubtitleIndex === i,
        };
      });

  const activeSubtitleUrl =
    activeSubtitleIndex >= 0
      ? (source.subtitles && source.subtitles[activeSubtitleIndex]?.url) ||
        source.subtitleUrls[activeSubtitleIndex] ||
        null
      : null;

  const handleSelectSubtitleTrack = (index: number) => {
    setActiveSubtitleIndex(index);
  };

  // C-key cycle: Off -> preferred full English -> Off. Never lands on the
  // sparse forced track the old Off<->0 toggle was stuck on.
  const handleCycleSubtitles = () => {
    setActiveSubtitleIndex((prev) =>
      prev === preferredSubtitleIndex ? -1 : preferredSubtitleIndex,
    );
  };

  const handleSubtitleOffsetChange = (newOffsetMs: number) => {
    setSubtitleOffsetMs(newOffsetMs);
  };

  const handleSelectAuto = () => {
    // Auto = ABR within the current attachment. The bandwidth watcher
    // resumes cross-family decisions on its own once the lock releases.
    setLockedQuality(null);
    setPendingLevel(null);
    pendingIntentRef.current = null;
    const video = videoRef.current;
    if (!video) return;
    const handle = getPlaybackHandle(video);
    if (handle) {
      handle.setQualityLevel(-1);
      return;
    }
    const hls = (video as unknown as { _hls?: {
      currentLevel: number;
      nextAutoLevel: number;
    } })._hls;
    if (!hls) return;
    hls.currentLevel = -1;
    hls.nextAutoLevel = -1;
  };

  // Menu indices come from the pre-parse manifest order, but the engine
  // strips foreign-codec levels after MANIFEST_PARSED (combined-master
  // fallback) — so the same number can mean different rungs, or clamp to
  // a wrong one. Resolve the menu row to the live engine position by
  // width first (widths are exact: 1280/1920/3840; non-16:9 heights like
  // 692/800/956/1040 drift between ladder and element readings), then
  // height, then bitrate, always bounds-clamped. Component-level so both
  // the click handler and the attach-window flush share it.
  const resolveEngineIndex = (
    handle: { getLevels: () => QualityLevel[] } | null | undefined,
    family: MediaFamily,
    menuIndex: number,
  ): number => {
    const engineCount = (() => {
      try {
        return handle?.getLevels()?.length ?? 0;
      } catch {
        return 0;
      }
    })();
    const clampToEngine = (index: number): number =>
      engineCount > 0 ? Math.max(0, Math.min(index, engineCount - 1)) : Math.max(0, index);
    try {
      const menuLevel = (familyLevels[family] ?? []).find((l) => l.index === menuIndex);
      const engineLevels = handle?.getLevels() ?? [];
      if (!menuLevel || engineLevels.length === 0) return clampToEngine(menuIndex);
      // Width-anchored first: menu widths are ladder-exact, heights vary
      // with crop (692 vs 720-class, 1040 vs 1080-class).
      let candidates = engineLevels;
      if (menuLevel.width != null) {
        const byWidth = engineLevels.filter((l) => l.width === menuLevel.width);
        if (byWidth.length > 0) candidates = byWidth;
      }
      const byHeight = candidates.filter((l) => l.height === menuLevel.height);
      if (byHeight.length > 0) candidates = byHeight;
      const exact =
        candidates.find((l) => menuLevel.bitrate != null && l.bitrate === menuLevel.bitrate) ??
        candidates[0];
      if (exact) {
        const position = engineLevels.indexOf(exact);
        if (position >= 0) return position;
      }
      return clampToEngine(menuIndex);
    } catch {
      return clampToEngine(menuIndex);
    }
  };

  const handleSelectQualityLevel = (targetFamily: MediaFamily, levelIndex: number) => {
    const video = videoRef.current;
    if (!video) return;
    // Same-rung no-op: setting nextLevel to the active rung fires no
    // LEVEL_SWITCHED, so UI would spin-till-timeout for zero change.
    // Detect via live handle and clear pending fast instead.
    try {
      if (targetFamily === family) {
        const live = getPlaybackHandle(video);
        const engIdx = live ? resolveEngineIndex(live, targetFamily, levelIndex) : levelIndex;
        const cur = live?.getQualityLevel?.() ?? -2;
        const snap = live?.getSnapshot?.() ?? null;
        const active = snap ? (snap.currentLevel >= 0 ? snap.currentLevel : snap.loadLevel) : cur;
        if (live && snap && !snap.autoEnabled && active === engIdx) {
          setLockedQuality({ family: targetFamily, index: levelIndex });
          setPendingLevel(null);
          return;
        }
        if (live && snap?.autoEnabled && active === engIdx) {
          // Already on this rung in Auto — pin it as a lock so checkmark
          // shows honestly, engine commits instantly (no-op in adapter).
          setLockedQuality({ family: targetFamily, index: levelIndex });
          setPendingLevel({ family: targetFamily, index: levelIndex });
          live.setQualityLevel(engIdx);
          return;
        }
      }
    } catch {
      // fall through to normal path
    }
    setLockedQuality({ family: targetFamily, index: levelIndex });
    setPendingLevel({ family: targetFamily, index: levelIndex });
    if (targetFamily === family) {
      // Same attachment: pin the rung through the engine-agnostic handle
      // so manual locks work on BOTH hls.js (Chrome/Firefox) and native
      // HLS (Safari). Adapter jumps immediately (currentLevel) with spin.
      const handle = getPlaybackHandle(video);
      if (handle) {
        handle.setQualityLevel(resolveEngineIndex(handle, targetFamily, levelIndex));
        return;
      }
      // No engine yet (attach window): queue the intent for the hls-levels
      // arrival instead of dropping it silently.
      pendingIntentRef.current = { family: targetFamily, index: levelIndex };
      // Fallback for the brief window before the handle is installed:
      // resolve against raw _hls levels length when available, and arm
      // both next + current for an instant jump (not queued next-only).
      const hls = (video as unknown as { _hls?: {
        currentLevel: number;
        nextLevel: number;
        loadLevel: number;
        nextAutoLevel: number;
        autoLevelEnabled: boolean;
        levels?: Array<unknown>;
      } })._hls;
      if (!hls) return;
      const count = Array.isArray(hls.levels) ? hls.levels.length : 0;
      const clamped = count > 0 ? Math.max(0, Math.min(levelIndex, count - 1)) : Math.max(0, levelIndex);
      try {
        hls.nextLevel = clamped;
      } catch {
        // ignore
      }
      try {
        hls.currentLevel = clamped;
      } catch {
        // ignore — nextLevel above still queues the switch
      }
      return;
    }
    // Cross-family rung (e.g. 720p, which only exists on H.264): re-attach
    // the target manifest at the current playhead, then pin the rung.
    // The bandwidth watcher stands down while locked (snap.autoEnabled).
    const capability = capabilityStore.current;
    if (!capability) return;
    const playhead = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const wasPlaying = !video.paused;
    setMode(`Trying ${targetFamily}…`);
    void PlaybackManager.instance()
      .attach(video, source, capability, targetFamily)
      .then((attached) => {
        if (!attached) return;
        setFamily(attached);
        setMode(`${capability.modeLabel} · ${attached}`);
        const freshHandle = getPlaybackHandle(video);
        freshHandle?.setQualityLevel(
          resolveEngineIndex(freshHandle, targetFamily, levelIndex),
        );

        const onReady = () => {
          video.removeEventListener("loadedmetadata", onReady);
          if (pendingReadyRef.current === onReady) pendingReadyRef.current = null;
          if (playhead > 1) {
            try {
              video.currentTime = playhead;
            } catch {
              // seek applied when ready
            }
          }
          if (wasPlaying) {
            void video.play().catch(() => undefined);
          }
        };

        if (video.readyState >= 1) {
          onReady();
        } else {
          if (pendingReadyRef.current) {
            video.removeEventListener("loadedmetadata", pendingReadyRef.current);
          }
          pendingReadyRef.current = onReady;
          video.addEventListener("loadedmetadata", onReady);
        }
      })
      .catch(() => undefined);
  };

  const handleExpandFromOutro = useCallback(() => {
    expandedByViewerRef.current = true;
    isCompletingRef.current = false;
    setIsCompleted(false);
  }, []);

  const handleReplay = useCallback(() => {
    expandedByViewerRef.current = false;
    isCompletingRef.current = false;
    setIsCompleted(false);
    if (videoEl) {
      videoEl.currentTime = 0;
      void videoEl.play().catch(() => undefined);
      setIsPlaying(true);
    }
  }, [videoEl]);

  return (
    <main
      ref={mainContainerRef}
      className="relative h-screen w-screen bg-[#0A0A0A] overflow-hidden select-none"
    >
      {/* 1. Post Playback Outro Screen (Backdrop art, Spotlight tint wash, Title treatment, Home/Watch Again CTA) */}
      <AnimatePresence>
        {isCompleted && !preview && (
          <PostPlaybackOutro
            movie={{
              assetId: source.assetId,
              title: movieDoc?.title || source.title,
              backdropUrl: movieDoc?.backdropUrl || source.backdropUrl,
              posterUrl: movieDoc?.posterUrl || source.posterUrl,
              titleTreatmentUrl:
                movieDoc?.titleTreatmentUrl && !movieDoc.titleTreatmentUrl.startsWith("/api/v3/assets/")
                  ? movieDoc.titleTreatmentUrl
                  : source.assetId
                    ? `/media/${source.assetId}/title-treatment.png`
                    : null,
              backdropTint: effectiveTint,
              posterTint: effectiveTint,
              tintColor: effectiveTint,
            }}
            onReplay={handleReplay}
          />
        )}
      </AnimatePresence>

      {/* 2. Video Player Window (Full-viewport during active playback, smoothly glides to top-right corner card on completion) */}
      <div
        className={`absolute z-40 transition-all duration-700 ease-[cubic-bezier(0.16,1,0.3,1)] bg-black will-change-transform ${
          isCompleted
            ? "top-5 right-5 sm:top-7 sm:right-7 md:top-8 md:right-10 w-[240px] sm:w-[320px] md:w-[400px] lg:w-[460px] aspect-video rounded-xl sm:rounded-2xl shadow-[0_24px_64px_rgba(0,0,0,0.95)] ring-1 ring-white/20 overflow-hidden cursor-pointer group"
            : "top-0 right-0 w-full h-full rounded-none shadow-none ring-0 overflow-hidden"
        }`}
        onClick={isCompleted ? handleExpandFromOutro : undefined}
        title={isCompleted ? "Click to expand credits" : undefined}
        style={{ cursor: isCompleted ? "pointer" : "default" }}
      >
        <video
          ref={attachVideoRef}
          className="h-full w-full object-contain bg-black"
          style={{ cursor: isCompleted ? "pointer" : "default" }}
          playsInline
          preload="auto"
          crossOrigin="anonymous"
          onClick={(e) => {
            if (isCompleted) return;
            const isTouch =
              ("pointerType" in e.nativeEvent && (e.nativeEvent as PointerEvent).pointerType === "touch") ||
              (typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches);
            if (isTouch) return;
            togglePlay();
          }}
        />

        {/* Hover Expand Badge on Corner Player */}
        {isCompleted && (
          <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity duration-200 flex items-center justify-center p-2 text-white pointer-events-none">
            <div className="flex items-center gap-2 rounded-full bg-black/80 border border-white/25 px-3.5 py-1.5 font-sans text-xs font-semibold backdrop-blur-md shadow-2xl transition-transform duration-150 group-hover:scale-105">
              <Maximize2 className="h-3.5 w-3.5 stroke-[2.2]" />
              <span>Expand Credits</span>
            </div>
          </div>
        )}

        {/* Transparent Drop-Shadow Subtitle Overlay (hidden in corner outro mode) */}
        {!isCompleted && (
          <SubtitleOverlay
            video={videoEl}
            activeUrl={activeSubtitleUrl}
            offsetMs={subtitleOffsetMs}
            isOsdVisible={isOsdVisible}
          />
        )}

        {/* Stats for Nerds Debug Overlay (toggle with . key) */}
        <StatsForNerds
          video={videoEl}
          modeLabel={mode}
          isOpen={showStats}
          onClose={() => setShowStats(false)}
        />

        {/* Autoplay was policy-blocked: the center Play button below is
            the tap target — this pill only explains the paused state so a
            blocked start never looks like a dead player. */}
        {!isCompleted && autoplayBlocked && !isPlaying && (
          <div className="tnum pointer-events-none absolute top-5 left-1/2 z-40 -translate-x-1/2 rounded-[8px] border border-[#333333] bg-[#141414] px-4 py-1.5 font-sans text-xs text-white/90 shadow-xl">
            Tap play to start
          </div>
        )}

        {/* Muted fallback is playing: one tap restores sound (a real user
            gesture, so it is always allowed). Offset below the toast slot
            so it never overlaps quality notifications. */}
        {!isCompleted && mutedAutoplay && isPlaying && (
          <button
            type="button"
            onClick={handleUnmute}
            className="tnum absolute top-16 left-1/2 z-40 -translate-x-1/2 rounded-[8px] border border-[#333333] bg-[#141414] px-4 py-1.5 font-sans text-xs text-white/90 shadow-xl transition-colors duration-150 ease-out hover:bg-[#242424]"
          >
            Tap to unmute
          </button>
        )}

        {/* Engine gave up after bounded retries (or the native element
            errored): offer an explicit retry instead of a frozen frame. In
            preview, reloading the admin page would discard unsaved markings,
            so the escape hatch just closes the preview. */}
        {!isCompleted && playbackFatal && (
          <button
            type="button"
            onClick={() => {
              if (preview) {
                onPreviewClose?.();
              } else {
                window.location.reload();
              }
            }}
            className="tnum absolute top-5 left-1/2 z-40 -translate-x-1/2 rounded-[8px] border border-[#E60023]/50 bg-[#141414] px-4 py-1.5 font-sans text-xs text-[#FF4D55] shadow-xl transition-colors duration-150 ease-out hover:bg-[#242424]"
          >
            {preview ? "Preview failed. Tap to close." : "Playback failed. Tap to retry."}
          </button>
        )}

        {/* Player controls */}
        <PlayerOSD
          assetId={source.assetId}
          title={source.title}
          video={videoEl}
          isPlaying={isPlaying}
          isStalled={isStalled && isPlaying}
          onTogglePlay={togglePlay}
          thumbnailVttUrl={source.thumbnailVttUrl}
          subtitleTracks={subtitleTracks}
          onSelectSubtitleTrack={handleSelectSubtitleTrack}
          onCycleSubtitles={handleCycleSubtitles}
          subtitleOffsetMs={subtitleOffsetMs}
          onSubtitleOffsetChange={handleSubtitleOffsetChange}
          lockedQuality={lockedQuality}
          pendingQuality={pendingLevel}
          familyLevels={familyLevels}
          availableFamilies={
            Object.keys(source.mediaFamilyManifests) as MediaFamily[]
          }
          onSelectAuto={handleSelectAuto}
          onSelectQualityLevel={handleSelectQualityLevel}
          qualityEnabled={qualityMenuEnabled}
          family={family}
          onVisibilityChange={setIsOsdVisible}
          onToggleStats={() => setShowStats((prev) => !prev)}
          onBackClick={preview ? onPreviewClose : undefined}
          hideBack={preview && !onPreviewClose}
          minimalTransport={preview}
          timelineMarkers={preview ? previewMarkers : undefined}
          onCaptureTime={preview ? onPreviewCapture : undefined}
          showStingerCapture={preview ? showStingerCapture : undefined}
          creditsStart={creditsStart}
          postCreditStingers={postCreditStingers}
          suppressControls={isCompleted}
        />
      </div>
    </main>
  );
}
