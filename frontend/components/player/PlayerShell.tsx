"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { PlaybackManager } from "@/core/playback/PlaybackManager";
import {
  getPlaybackHandle,
  setCapabilityReport,
  updateCapabilityReport,
} from "@/core/playback/playbackHandle";
import {
  decideFamilySwitch,
  DOWN_BUFFER_REQUIRE_S,
  UP_MIN_BUFFER_S,
} from "@/core/playback/familySwitch";
import {
  parseMasterPlaylist,
  estimateResourceBandwidthBps,
} from "@/core/playback/playlist";
import { useMutation, useConvex } from "convex/react";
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
import { familyCodecHdr, formatRenditionLabel } from "@/lib/formatters";
import { getProbedCapability } from "@/lib/capability";
import { PlayerOSD } from "./PlayerOSD";
import type { SubtitleTrackOption } from "./SubtitleMenu";
import type { QualityLevel } from "./QualityMenu";
import { SubtitleOverlay } from "./SubtitleOverlay";
import { StatsForNerds } from "./StatsForNerds";

const SAVE_INTERVAL_SECONDS = 20;

// Quality levels are unknown until the manifest is parsed and the real
// rung list arrives via the "hls-levels" event. The menu shows Auto-only
// until then — never placeholder bitrates (a previous fallback ladder
// overstated low rungs 2-3x vs real HEVC manifests).

export type AbrToast = {
  key: number;
  height: number;
  width?: number;
  bitrate?: number;
  auto: boolean;
};

export function PlayerShell({ source }: { source: PlaybackSource }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const convex = useConvex();
  const saveProgressMutation = useMutation(api.continueWatching.saveProgress);
  const viewerId = getViewerId();

  // Live element state — children receive a real element, never a stale null.
  // videoRef.current is null during first render, so mirror it into state.
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const [mode, setMode] = useState("Detecting playback capability…");
  const [isPlaying, setIsPlaying] = useState(false);
  const [isOsdVisible, setIsOsdVisible] = useState(true);
  const [showStats, setShowStats] = useState(false);
  const [abrToast, setAbrToast] = useState<AbrToast | null>(null);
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

  // Subtitle state: default to Track 0 (English) when subtitles are present
  const hasSubtitles =
    (source.subtitles && source.subtitles.length > 0) ||
    source.subtitleUrls.length > 0;
  const [activeSubtitleIndex, setActiveSubtitleIndex] = useState(
    hasSubtitles ? 0 : -1,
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
  const [family, setFamily] = useState<MediaFamily | null>(null);
  // Every published rung per family, parsed from each master playlist once
  // per title. Powers the grouped quality menu; live levels for the
  // attached family still arrive via the hls-levels event.
  const [familyLevels, setFamilyLevels] = useState<Record<string, QualityLevel[]>>({});
  // Capability snapshot shared with the cross-family switch below (the
  // effect-local capabilityRef is unreachable from event handlers).
  const capabilityStore = useRef<BrowserCapability | null>(null);

  // Tier names (never raw heights): codec context comes from the attached family.
  const toastLabel = (height: number, width?: number, fam?: MediaFamily | null): string =>
    formatRenditionLabel(width ?? null, height, familyCodecHdr(fam ?? family).codec).tierShort;

  // Pre-parse every published family manifest once per title so the
  // quality menu can list all rungs (720p lives on H.264 only). Failures
  // leave that family out of the menu; the attached family's live levels
  // still arrive via hls-levels.
  useEffect(() => {
    let cancelled = false;
    const entries = Object.entries(source.mediaFamilyManifests) as Array<[MediaFamily, string]>;
    void Promise.all(
      entries.map(async ([fam, url]) => {
        if (!url) return;
        try {
          const res = await fetch(url, { cache: "no-store" });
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
        }
      }),
    );
    return () => {
      cancelled = true;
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
    document.body.style.overflow = "hidden";
    document.documentElement.style.overscrollBehavior = "none";
    return () => {
      document.body.style.overflow = prevOverflow;
      document.documentElement.style.overscrollBehavior = prevOverscroll;
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let resumePosition: number | null = null;
    let lastSavedPosition = -Infinity;
    let hydrated = false;

    const video = videoRef.current;
    if (!video) return;
    const manager = PlaybackManager.instance();
    const sessionId = createPlaybackSessionId();
    // Demotion state lives in refs (not state) so the fatal handler always
    // sees the current family without re-subscribing listeners.
    const capabilityRef: { current: BrowserCapability | null } = { current: null };
    const familyRef: { current: MediaFamily | null } = { current: null };
    const demotedRef: { current: MediaFamily[] } = { current: [] };
    const switchSucceededRef: { current: boolean } = { current: false };
    const lastSwitchAtRef: { current: number } = { current: Date.now() };
    const bwStreakRef: { current: { low: number; high: number } } = {
      current: { low: 0, high: 0 },
    };
    const ladderCacheRef: {
      current: Map<MediaFamily, { floor: number; ceiling: number }>;
    } = { current: new Map() };
    const switchInFlightRef: { current: boolean } = { current: false };
    const autoSwitchCountRef: { current: number } = { current: 0 };

    const telemetry = (event: string) => {
      void recordPlaybackTelemetry(
        source.assetId,
        sessionId,
        event,
        Number.isFinite(video.currentTime) ? video.currentTime : null,
      ).catch(() => undefined);
    };

    const persist = (force = false) => {
      if (!hydrated) return; // Never overwrite prior progress before hydration
      if (!Number.isFinite(video.duration) || video.duration <= 0) return;
      // Never clobber a real row with a ~zero position: opening then
      // immediately closing a title (autoplay blocked, bounce) must not
      // erase existing progress. The list endpoint ignores <=30s anyway.
      if (!video.ended && video.currentTime < 1) return;
      if (!force && video.currentTime - lastSavedPosition < SAVE_INTERVAL_SECONDS) return;
      lastSavedPosition = video.currentTime;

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

      const rawUrl = process.env.NEXT_PUBLIC_CONVEX_URL || "https://sensible-lark-802.convex.cloud";
      const siteUrl = rawUrl.replace(".cloud", ".site").replace(/\/$/, "");
      const beaconEndpoint = `${siteUrl}/api/save-progress-beacon`;

      if (typeof navigator !== "undefined" && navigator.sendBeacon) {
        navigator.sendBeacon(beaconEndpoint, payload);
      } else {
        void fetch(beaconEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          keepalive: true,
        }).catch(() => undefined);
      }
    };

    window.addEventListener("beforeunload", sendBeaconProgress);
    window.addEventListener("pagehide", sendBeaconProgress);

    const onLoadedMetadata = () => {
      if (resumePosition !== null && video.duration > 0) {
        if (resumePosition < video.duration - 1) {
          video.currentTime = resumePosition;
        }
        resumePosition = null;
      }
    };

    const lastAdvanceRef: { current: number } = { current: -1 };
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
      try {
        if (!video.paused && video.readyState >= 3) return;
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
    const onSeeking = () => telemetry("seeking");
    const onSeeked = () => persist(true);
    const onEnded = () => {
      setIsPlaying(false);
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
    };
    const onHlsLevelSwitched = (e: Event) => {
      const custom = e as CustomEvent<{ height: number; width?: number; bitrate: number; levelIndex: number; auto: boolean }>;
      if (custom.detail) {
        // Surface quality activity so both auto shifts AND manual locks
        // are visible — the video definitely changed when this fires.
        setAbrToast({
          key: Date.now(),
          height: custom.detail.height,
          width: custom.detail.width,
          bitrate: custom.detail.bitrate,
          auto: custom.detail.auto,
        });
      }
    };

    video.addEventListener("loadedmetadata", onLoadedMetadata);
    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("seeking", onSeeking);
    video.addEventListener("seeked", onSeeked);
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
      const next = FAMILY_PREFERENCE.filter(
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
      if (!capability) return;
      switchSucceededRef.current = false;
      demotedRef.current = [...demotedRef.current, next];
      const playhead = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      const wasPlaying = !video.paused;
      setMode(`Trying ${next}…`);
      telemetry(reason);
      try {
        const family = await manager.attach(video, source, capability, next);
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
        const onReady = () => {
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
          video.addEventListener("loadedmetadata", onReady, { once: true });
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

    // Bandwidth-driven cross-family switching (5s tick): hls.js ABR only
    // adapts WITHIN one codec, so a family whose floor outruns the network
    // would otherwise stall instead of stepping to a cheaper codec (and a
    // rich family is never reached upward). Sustained streaks in both
    // directions; manual locks, pauses, fatal UI, in-flight switches and
    // the post-switch cooldown all stand the watcher down.
    const ensureLadder = async (
      family: MediaFamily,
      manifestUrl: string,
    ): Promise<{ floor: number; ceiling: number } | null> => {
      const cached = ladderCacheRef.current.get(family);
      if (cached) return cached;
      try {
        const res = await fetch(manifestUrl, { cache: "no-store" });
        if (!res.ok) return null;
        const variants = parseMasterPlaylist(await res.text(), manifestUrl);
        const avgs = variants
          .map((v) => v.averageBandwidth ?? v.bandwidth)
          .filter((bw) => Number.isFinite(bw) && bw > 0);
        if (avgs.length === 0) return null;
        const ladder = { floor: Math.min(...avgs), ceiling: Math.max(...avgs) };
        ladderCacheRef.current.set(family, ladder);
        return ladder;
      } catch {
        return null;
      }
    };

    const bandwidthTick = async (): Promise<void> => {
      if (disposed || switchInFlightRef.current) return;
      const current = familyRef.current;
      if (!current || video.paused) {
        bwStreakRef.current = { low: 0, high: 0 };
        return;
      }
      const handle = getPlaybackHandle(video);
      const snap = handle?.getSnapshot() ?? null;
      // Manual quality lock: the viewer chose; never second-guess.
      if (snap && !snap.autoEnabled) {
        bwStreakRef.current = { low: 0, high: 0 };
        return;
      }
      if (Date.now() - lastSwitchAtRef.current < 45_000) return;
      if (autoSwitchCountRef.current >= 4) return;
      const throughput =
        (snap?.measuredBandwidth && snap.measuredBandwidth > 0
          ? snap.measuredBandwidth
          : estimateResourceBandwidthBps()) ?? null;
      // Forward buffer is ground truth: throughput predicts, buffer confirms.
      // Healthy buffer vetoes a down-switch (avoids tearing down on a brief
      // dip); thin buffer vetoes an up-switch (avoids stalling right after
      // an expensive re-attach). Same 12s / 20s numbers as within-family.
      let forwardBufferS = 0;
      try {
        const ct = video.currentTime;
        for (let i = 0; i < video.buffered.length; i += 1) {
          if (video.buffered.start(i) <= ct && video.buffered.end(i) >= ct) {
            forwardBufferS = video.buffered.end(i) - ct;
            break;
          }
        }
      } catch {
        forwardBufferS = 0;
      }
      const available = (Object.keys(source.mediaFamilyManifests) as MediaFamily[]);
      // Never auto-steer into a family this decoder can't handle (e.g. an
      // AV1 rung on a pre-AV1 iPhone with fat bandwidth). Unproven
      // capability fails open to today's behavior — the probe resolves
      // before playback in every normal path.
      const proven = capabilityStore.current;
      const orderedAvailable = FAMILY_PREFERENCE.filter(
        (f) => available.includes(f) && (!proven || familyDecodable(proven, f)),
      );
      const floors = new Map<MediaFamily, number>();
      const ceilings = new Map<MediaFamily, number>();
      await Promise.all(
        orderedAvailable.map(async (family) => {
          const url = source.mediaFamilyManifests[family];
          if (!url) return;
          const ladder = await ensureLadder(family, url);
          if (!ladder) return;
          floors.set(family, ladder.floor);
          ceilings.set(family, ladder.ceiling);
        }),
      );
      const floor = floors.get(current) ?? null;
      if (floor != null && floor > 0 && throughput != null && throughput > 0) {
        // Down streak counts only when BOTH throughput and buffer agree —
        // otherwise a brief dip with 40s saved would tear down for nothing.
        if (throughput < floor * 0.9 && forwardBufferS < DOWN_BUFFER_REQUIRE_S) {
          bwStreakRef.current.low += 1;
          bwStreakRef.current.high = 0;
        } else {
          bwStreakRef.current.low = 0;
          // High streak counts only with real headroom over a richer ceiling
          // AND a healthy buffer to land on.
          const richer = orderedAvailable[orderedAvailable.indexOf(current) - 1];
          const ceiling = richer != null ? ceilings.get(richer) ?? null : null;
          if (
            ceiling != null &&
            ceiling > 0 &&
            throughput > ceiling * 1.4 &&
            forwardBufferS > UP_MIN_BUFFER_S
          ) {
            bwStreakRef.current.high += 1;
          } else {
            bwStreakRef.current.high = 0;
          }
        }
      }
      const target = decideFamilySwitch({
        current,
        orderedAvailable,
        floors,
        ceilings,
        throughputBps: throughput,
        lowStreak: bwStreakRef.current.low,
        highStreak: bwStreakRef.current.high,
        forwardBufferS,
      });
      if (!target || disposed || switchInFlightRef.current) return;
      bwStreakRef.current = { low: 0, high: 0 };
      autoSwitchCountRef.current += 1;
      switchInFlightRef.current = true;
      try {
        await switchToFamily(target, `bw-switch:${target}`);
      } catch {
        // Stay on the current family; the next tick re-evaluates unless
        // the auto-switch budget is spent.
      } finally {
        switchInFlightRef.current = false;
      }
    };
    const bandwidthTimer = window.setInterval(() => {
      void bandwidthTick();
    }, 5000);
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
    // server row stays authoritative and ?t= is only a fallback.
    let autoplayRequested = false;
    let urlResumeAt: number | null = null;
    try {
      const params = new URLSearchParams(window.location.search);
      autoplayRequested = params.get("autoplay") === "1";
      const t = Number(params.get("t"));
      if (Number.isFinite(t) && t > 0) urlResumeAt = t;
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
        if (!disposed) {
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
              if (!disposed) {
                hydrated = true;
                if (urlResumeAt !== null) {
                  resumePosition = urlResumeAt;
                  if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
                    onLoadedMetadata();
                  }
                }
              }
            });
        }
      });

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
        return manager.attach(video, source, capability).then((family) => ({ capability, family }));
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
      window.removeEventListener("beforeunload", sendBeaconProgress);
      window.removeEventListener("pagehide", sendBeaconProgress);
      persist(true);
      sendBeaconProgress();
      manager.detach(video);
      video.removeEventListener("loadedmetadata", onLoadedMetadata);
      video.removeEventListener("timeupdate", onTimeUpdate);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("stalled", onWaiting);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("seeking", onSeeking);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("volumechange", onVolumeChange);
      video.removeEventListener("canplay", onMediaReady);
      video.removeEventListener("loadeddata", onMediaReady);
      video.removeEventListener("hls-levels", onHlsLevels);
      video.removeEventListener("hls-level-switched", onHlsLevelSwitched);
      video.removeEventListener("playback-fatal", onPlaybackFatal);
    };
  }, [source]);

  // Auto-dismiss the ABR toast
  useEffect(() => {
    if (!abrToast) return;
    const timer = window.setTimeout(() => setAbrToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [abrToast]);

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

  const handleSubtitleOffsetChange = (newOffsetMs: number) => {
    setSubtitleOffsetMs(newOffsetMs);
  };

  const handleSelectAuto = () => {
    // Auto = ABR within the current attachment. The bandwidth watcher
    // resumes cross-family decisions on its own once the lock releases.
    setLockedQuality(null);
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

  const handleSelectQualityLevel = (targetFamily: MediaFamily, levelIndex: number) => {
    const video = videoRef.current;
    if (!video) return;
    setLockedQuality({ family: targetFamily, index: levelIndex });
    if (targetFamily === family) {
      // Same attachment: pin the rung through the engine-agnostic handle
      // so manual locks work on BOTH hls.js (Chrome/Firefox) and native
      // HLS (Safari).
      const handle = getPlaybackHandle(video);
      if (handle) {
        handle.setQualityLevel(levelIndex);
        return;
      }
      // Fallback for the brief window before the handle is installed.
      const hls = (video as unknown as { _hls?: {
        currentLevel: number;
        nextLevel: number;
        loadLevel: number;
        nextAutoLevel: number;
        autoLevelEnabled: boolean;
      } })._hls;
      if (!hls) return;
      hls.nextLevel = levelIndex;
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
        getPlaybackHandle(video)?.setQualityLevel(levelIndex);

        const onReady = () => {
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
          video.addEventListener("loadedmetadata", onReady, { once: true });
        }
      })
      .catch(() => undefined);
  };

  return (
    <main className="relative h-screen w-screen bg-black overflow-hidden select-none">
      {/*
        Video Container: Note: Intentionally UNCLIPPED (no rounded corners or overflow:hidden)
        during playback to ensure macOS promotes the video plane directly to a zero-copy
        hardware overlay on Apple Silicon Metal.
      */}
      <div className="relative h-full w-full bg-black flex items-center justify-center">
        <video
          ref={attachVideoRef}
          className="h-full w-full object-contain bg-black"
          playsInline
          preload="auto"
          crossOrigin="anonymous"
          onClick={(e) => {
            const isTouch =
              ("pointerType" in e.nativeEvent && (e.nativeEvent as PointerEvent).pointerType === "touch") ||
              (typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches);
            if (isTouch) return;
            togglePlay();
          }}
        />

        {/* Transparent Drop-Shadow Subtitle Overlay */}
        <SubtitleOverlay
          video={videoEl}
          activeUrl={activeSubtitleUrl}
          offsetMs={subtitleOffsetMs}
          isOsdVisible={isOsdVisible}
        />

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
        {autoplayBlocked && !isPlaying && (
          <div className="tnum pointer-events-none absolute top-5 left-1/2 z-40 -translate-x-1/2 rounded-full border border-[#333333] bg-[#141414] px-4 py-1.5 font-sans text-xs text-white/90 shadow-xl">
            Tap play to start
          </div>
        )}

        {/* Muted fallback is playing: one tap restores sound (a real user
            gesture, so it is always allowed). Offset below the toast slot
            so it never overlaps quality notifications. */}
        {mutedAutoplay && isPlaying && (
          <button
            type="button"
            onClick={handleUnmute}
            className="tnum absolute top-16 left-1/2 z-40 -translate-x-1/2 rounded-full border border-[#333333] bg-[#141414] px-4 py-1.5 font-sans text-xs text-white/90 shadow-xl transition-colors duration-150 ease-out hover:bg-[#242424]"
          >
            Tap to unmute
          </button>
        )}

        {/* Quality activity toast: resolution only, no bitrate noise */}
        {abrToast && (lockedQuality == null || !abrToast.auto) && (
          <div
            key={abrToast.key}
            className="tnum pointer-events-none absolute top-5 left-1/2 z-40 -translate-x-1/2 rounded-full border border-[#333333] bg-[#141414] px-4 py-1.5 font-sans text-xs text-white/90 shadow-xl"
          >
            {abrToast.auto ? `Auto · ${toastLabel(abrToast.height, abrToast.width)}` : toastLabel(abrToast.height, abrToast.width)}
          </div>
        )}

        {/* Manual quality lock badge */}
        {lockedQuality != null && (() => {
          const locked = (familyLevels[lockedQuality.family] ?? []).find(
            (l) => l.index === lockedQuality.index,
          );
          return (
          <div className="tnum pointer-events-none absolute top-5 left-1/2 z-40 -translate-x-1/2 rounded-full border border-[#E60023]/40 bg-[#141414] px-4 py-1.5 font-sans text-xs text-[#FF4D55] shadow-xl">
            Locked {locked ? toastLabel(locked.height, locked.width, lockedQuality.family) : ""} · Auto off
          </div>
          );
        })()}

        {/* Engine gave up after bounded retries (or the native element
            errored): offer an explicit retry instead of a frozen frame. */}
        {playbackFatal && (
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="tnum absolute top-5 left-1/2 z-40 -translate-x-1/2 rounded-full border border-[#E60023]/50 bg-[#141414] px-4 py-1.5 font-sans text-xs text-[#FF4D55] shadow-xl transition-colors duration-150 ease-out hover:bg-[#242424]"
          >
            Playback failed. Tap to retry.
          </button>
        )}

        {/* Player controls */}
        <PlayerOSD
          title={source.title}
          video={videoEl}
          isPlaying={isPlaying}
          isStalled={isStalled && isPlaying}
          onTogglePlay={togglePlay}
          thumbnailVttUrl={source.thumbnailVttUrl}
          subtitleTracks={subtitleTracks}
          onSelectSubtitleTrack={handleSelectSubtitleTrack}
          subtitleOffsetMs={subtitleOffsetMs}
          onSubtitleOffsetChange={handleSubtitleOffsetChange}
          lockedQuality={lockedQuality}
          familyLevels={familyLevels}
          availableFamilies={
            Object.keys(source.mediaFamilyManifests) as MediaFamily[]
          }
          onSelectAuto={handleSelectAuto}
          onSelectQualityLevel={handleSelectQualityLevel}
          family={family}
          onVisibilityChange={setIsOsdVisible}
          onToggleStats={() => setShowStats((prev) => !prev)}
        />
      </div>
    </main>
  );
}
