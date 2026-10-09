"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  HelpCircle,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
} from "lucide-react";
import { SeekTimeline } from "./SeekTimeline";
import type { TimelineMarker } from "./SeekTimeline";
import { VerticalVolumeControl } from "./VerticalVolumeControl";
import { SubtitleMenu, type SubtitleTrackOption } from "./SubtitleMenu";
import { QualityMenu, type LockedQuality, type QualityLevel } from "./QualityMenu";
import { KeyboardHelpHUD } from "./KeyboardHelpHUD";
import { PostCreditStingerPill, type StingerSpan } from "./PostCreditStingerPill";
import type { MediaFamily } from "@/types/v3";

interface PlayerOSDProps {
  creditsStart?: number | null;
  postCreditStingers?: StingerSpan[] | null;
  title: string;
  video: HTMLVideoElement | null;
  isPlaying: boolean;
  onTogglePlay: () => void;
  thumbnailVttUrl?: string | null;
  subtitleTracks: SubtitleTrackOption[];
  onSelectSubtitleTrack: (index: number) => void;
  onCycleSubtitles: () => void;
  subtitleOffsetMs: number;
  onSubtitleOffsetChange: (offsetMs: number) => void;
  lockedQuality: LockedQuality | null;
  pendingQuality: LockedQuality | null;
  familyLevels: Record<string, QualityLevel[]>;
  availableFamilies: MediaFamily[];
  onSelectAuto: () => void;
  onSelectQualityLevel: (family: MediaFamily, index: number) => void;
  /** Attached codec family (e.g. "hevc-hdr10") for tier labels + data cost. */
  family: string | null;
  /** Playing but starved for data: pin the controls instead of auto-hiding
   * over a frozen frame. */
  isStalled?: boolean;
  onVisibilityChange?: (visible: boolean) => void;
  onToggleStats?: () => void;
  /** Overlay hosts (admin preview): close the overlay instead of leaving. */
  onBackClick?: () => void;
  /** Inline embeds (admin section): no leaving to do, hide the back slot. */
  hideBack?: boolean;
  /** Visible ticks on the seek bar (click seeks; scrubs snap to them). */
  timelineMarkers?: TimelineMarker[];
  /** Preview-only capture: writes the live playhead into the admin form. */
  onCaptureTime?: (seconds: number, kind: "credits" | "stinger") => void;
  /** Show the stinger capture alongside the credits capture. */
  showStingerCapture?: boolean;
  /** Minimal transport (admin preview): no title cluster, keyboard help
      or quality menu — play, seek, volume, timecode, capture only. */
  minimalTransport?: boolean;
  /** Suppress all HUD overlays, gradients, and transport controls (used during completion transition). */
  suppressControls?: boolean;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const s = Math.floor(seconds);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  }
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function PlayerOSD({
  title,
  video,
  isPlaying,
  isStalled = false,
  onTogglePlay,
  thumbnailVttUrl,
  subtitleTracks,
  onSelectSubtitleTrack,
  onCycleSubtitles,
  subtitleOffsetMs,
  onSubtitleOffsetChange,
  lockedQuality,
  pendingQuality,
  familyLevels,
  availableFamilies,
  onSelectAuto,
  onSelectQualityLevel,
  family,
  onVisibilityChange,
  onToggleStats,
  onBackClick,
  hideBack,
  timelineMarkers,
  onCaptureTime,
  showStingerCapture,
  minimalTransport,
  creditsStart,
  postCreditStingers,
  suppressControls = false,
}: PlayerOSDProps) {
  const [isVisible, setIsVisible] = useState(true);
  // Only one popup menu at a time — opening one closes the other.
  const [openMenu, setOpenMenu] = useState<"subtitles" | "quality" | null>(null);
  const [showKeyboardHelp, setShowKeyboardHelp] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [bufferedRanges, setBufferedRanges] = useState<{ start: number; end: number }[]>([]);
  const hideTimerRef = useRef<number | null>(null);

  const controlsVisible = !suppressControls && (isVisible || !isPlaying);

  useEffect(() => {
    if (suppressControls) {
      setOpenMenu(null);
      setShowKeyboardHelp(false);
    }
  }, [suppressControls]);

  useEffect(() => {
    onVisibilityChange?.(controlsVisible);
  }, [controlsVisible, onVisibilityChange]);

  const lastPointerMoveRef = useRef<number>(0);
  // Pointer path stays throttled (100ms gate): mousemove storms must not
  // churn timers. Programmatic path (keyboard, seeks, menu close,
  // stall recovery) is unthrottled — it must always re-arm, never be
  // swallowed by a recent pointer stamp.
  const armHideTimer = useCallback(() => {
    setIsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = null;
    // Never auto-hide over a stall or while any popover menu (quality, subtitles) is open.
    if (isPlaying && !isStalled && !openMenu) {
      hideTimerRef.current = window.setTimeout(() => {
        hideTimerRef.current = null;
        setIsVisible(false);
      }, 2800);
    }
  }, [isPlaying, isStalled, openMenu]);
  const resetHideTimer = () => {
    const now = Date.now();
    if (now - lastPointerMoveRef.current < 100) return;
    lastPointerMoveRef.current = now;
    armHideTimer();
  };

  // Arm the auto-hide timer on mount / when playback starts so the OSD is
  // never pinned on screen, and always release it on unmount or when menus open.
  useEffect(() => {
    if (isPlaying && !isStalled && !openMenu) {
      armHideTimer();
    } else {
      setIsVisible(true);
      if (hideTimerRef.current) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    }
    return () => {
      if (hideTimerRef.current) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };
  }, [isPlaying, isStalled, openMenu, armHideTimer]);

  useEffect(() => {
    if (!video) return;

    // Only publish when ranges actually changed: timeupdate fires ~4Hz and
    // a fresh array identity every tick re-renders the whole OSD subtree
    // (seeker, both menus) for zero visual difference.
    const prevRangesRef: { current: { start: number; end: number }[] } = { current: [] };
    const syncBuffered = () => {
      const ranges: { start: number; end: number }[] = [];
      for (let i = 0; i < video.buffered.length; i++) {
        ranges.push({
          start: video.buffered.start(i),
          end: video.buffered.end(i),
        });
      }
      const prev = prevRangesRef.current;
      const same =
        prev.length === ranges.length &&
        prev.every((r, i) => r.start === ranges[i].start && r.end === ranges[i].end);
      if (same) return;
      prevRangesRef.current = ranges;
      setBufferedRanges(ranges);
    };

    const handleTimeUpdate = () => {
      // Quarter-second playhead granularity: timeupdate repeats identical
      // values and each setState re-renders seeker + menus.
      const quantized = Math.round(video.currentTime * 4) / 4;
      setCurrentTime((prev) => (prev === quantized ? prev : quantized));
      syncBuffered();
    };

    const handleDurationChange = () => {
      if (Number.isFinite(video.duration)) setDuration(video.duration);
    };

    const handleVolumeChange = () => {
      setVolume(video.volume);
      setIsMuted(video.muted);
    };

    const handleFullscreenChange = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      setIsFullscreen(!!document.fullscreenElement || !!doc.webkitFullscreenElement);
    };

    // iPhone Safari never fires standard fullscreenchange — it uses
    // separate begin/end events on the video element for native playback.
    const handleWebkitBegin = () => setIsFullscreen(true);
    const handleWebkitEnd = () => setIsFullscreen(false);

    video.addEventListener("timeupdate", handleTimeUpdate);
    video.addEventListener("progress", syncBuffered);
    video.addEventListener("seeked", syncBuffered);
    video.addEventListener("loadedmetadata", syncBuffered);
    video.addEventListener("durationchange", handleDurationChange);
    video.addEventListener("volumechange", handleVolumeChange);
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    video.addEventListener("webkitbeginfullscreen", handleWebkitBegin);
    video.addEventListener("webkitendfullscreen", handleWebkitEnd);

    handleTimeUpdate();
    handleDurationChange();
    handleVolumeChange();

    return () => {
      video.removeEventListener("timeupdate", handleTimeUpdate);
      video.removeEventListener("progress", syncBuffered);
      video.removeEventListener("seeked", syncBuffered);
      video.removeEventListener("loadedmetadata", syncBuffered);
      video.removeEventListener("durationchange", handleDurationChange);
      video.removeEventListener("volumechange", handleVolumeChange);
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      video.removeEventListener("webkitbeginfullscreen", handleWebkitBegin);
      video.removeEventListener("webkitendfullscreen", handleWebkitEnd);
    };
  }, [video]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        return;
      }
      if (!video) return;
      // Escape closes open menus first, then modal overlays, then stats, then exits fullscreen.
      if (e.key === "Escape") {
        if (openMenu) {
          setOpenMenu(null);
          armHideTimer();
          return;
        }
        if (showKeyboardHelp) {
          setShowKeyboardHelp(false);
          return;
        }
        onToggleStats?.();
        return;
      }
      if (e.key === "?" || (e.shiftKey && e.key === "/")) {
        e.preventDefault();
        setShowKeyboardHelp((prev) => !prev);
        return;
      }
      // Visibility re-arms AFTER the action below (never before): the
      // pre-toggle guard values are stale by definition, and the 100ms
      // pointer gate would swallow the post-toggle re-arm and pin the OSD.
      switch (e.key.toLowerCase()) {
        case " ":
        case "k":
          e.preventDefault();
          onTogglePlay();
          armHideTimer();
          break;
        case "j":
        case "arrowleft":
          e.preventDefault();
          handleSeek(Math.max(0, video.currentTime - 10));
          break;
        case "l":
        case "arrowright":
          e.preventDefault();
          handleSeek(Math.min(video.duration || Infinity, video.currentTime + 10));
          break;
        case "arrowup":
          e.preventDefault();
          video.volume = Math.min(1, video.volume + 0.1);
          video.muted = false;
          armHideTimer();
          break;
        case "arrowdown":
          e.preventDefault();
          video.volume = Math.max(0, video.volume - 0.1);
          armHideTimer();
          break;
        case "m":
          e.preventDefault();
          video.muted = !video.muted;
          armHideTimer();
          break;
        case "c":
          e.preventDefault();
          onCycleSubtitles();
          armHideTimer();
          break;
        case "f":
          e.preventDefault();
          armHideTimer();
          {
            const doc = document as Document & { webkitFullscreenElement?: Element | null };
            if (!document.fullscreenElement && !doc.webkitFullscreenElement) {
              try {
                const orient = screen.orientation as ScreenOrientation & {
                  lock?: (o: "landscape") => Promise<void>;
                };
                void orient.lock?.("landscape").catch(() => undefined);
              } catch {
                // ignore — orientation lock is optional
              }
              const target = (video.closest("main") || video.parentElement) as HTMLElement | null;
              try {
                const res = target?.requestFullscreen() as unknown;
                if (res instanceof Promise) void (res as Promise<void>).catch(() => undefined);
              } catch {
                // ignore — button path has the webkit fallback
              }
            } else if (document.fullscreenElement) {
              void document.exitFullscreen().catch(() => undefined);
            }
          }
          break;
        case ".":
          e.preventDefault();
          onToggleStats?.();
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [video, onTogglePlay, onToggleStats, showKeyboardHelp, subtitleTracks, onSelectSubtitleTrack, armHideTimer]);

  const pendingSeekRef = useRef<number | null>(null);
  const seekResumeRef = useRef(false);
  const clampSeek = (t: number): number => {
    if (!video) return t;
    let target = Number.isFinite(t) ? t : 0;
    target = Math.max(0, target);
    try {
      const dur = video.duration;
      if (Number.isFinite(dur) && dur > 0) target = Math.min(target, Math.max(0, dur - 0.25));
      const seekable = video.seekable;
      if (seekable && seekable.length > 0) {
        // Clamp into the nearest seekable range so Safari native never
        // lands outside buffered/seekable and parks at 0s forward buffer.
        let best = target;
        let bestDist = Infinity;
        for (let i = 0; i < seekable.length; i += 1) {
          const s = seekable.start(i);
          const e = seekable.end(i);
          if (target >= s && target <= e) {
            best = target;
            bestDist = 0;
            break;
          }
          const d = target < s ? s - target : target - e;
          if (d < bestDist) {
            bestDist = d;
            best = target < s ? s + 0.05 : Math.max(s, e - 0.1);
          }
        }
        target = best;
      }
    } catch {
      // ignore — best-effort clamp only
    }
    return target;
  };
  const doSeek = (timeSeconds: number) => {
    if (!video) return;
    const target = clampSeek(timeSeconds);
    try {
      const vw = video as HTMLVideoElement & { fastSeek?: (t: number) => void };
      if (typeof vw.fastSeek === "function" && !video.seeking) {
        try {
          vw.fastSeek(target);
          return;
        } catch {
          // fall through to precise seek
        }
      }
      video.currentTime = target;
    } catch {
      // ignore seek failures during source swap
    }
  };
  const handleSeek = (timeSeconds: number) => {
    if (!video) return;
    // Manual scrub takes over: drop any pending exact-seek correction.
    exactSeekRef.current = null;
    // Accumulate rapid +/-10s presses: each press adds to the last
    // requested target (live element position when idle), never drops.
    // The old 150ms drop-gate lost presses and left stats/buffer readers
    // on a stale playhead, reading as "seek broke buffering".
    const now = Date.now();
    const last = (handleSeek as unknown as { _last?: number })._last ?? 0;
    const base =
      pendingSeekRef.current !== null
        ? pendingSeekRef.current
        : (() => {
            try {
              return video.currentTime;
            } catch {
              return timeSeconds;
            }
          })();
    // If this call already carries an absolute target (buttons compute
    // from live currentTime at click time), prefer it when idle; when a
    // seek is in flight, accumulate relative deltas instead of jumping
    // back to a stale base.
    let target: number;
    try {
      if (pendingSeekRef.current !== null || (video.seeking && now - last < 250)) {
        const delta = timeSeconds - video.currentTime;
        target = base + (Number.isFinite(delta) ? delta : 0);
      } else {
        target = timeSeconds;
      }
    } catch {
      target = timeSeconds;
    }
    (handleSeek as unknown as { _last?: number })._last = now;
    pendingSeekRef.current = clampSeek(target);
    if (!video.seeking) {
      seekResumeRef.current = !video.paused;
      doSeek(pendingSeekRef.current);
    } else {
      // Coalesce: fire the latest target on seeked instead of stacking
      // aborts that leave Safari native parked with 0s forward buffer.
      return;
    }
    armHideTimer();
  };
  useEffect(() => {
    if (!video) return;
    const onSeekedCoalesced = () => {
      const pending = pendingSeekRef.current;
      pendingSeekRef.current = null;
      if (pending !== null) {
        try {
          if (Math.abs(video.currentTime - pending) > 0.35) {
            pendingSeekRef.current = pending;
            doSeek(pending);
            return;
          }
        } catch {
          // fall through to resume
        }
      }
      try {
        if (seekResumeRef.current && video.paused && video.readyState >= 2) {
          void video.play().catch(() => undefined);
        }
      } catch {
        // ignore
      }
      seekResumeRef.current = false;
    };
    video.addEventListener("seeked", onSeekedCoalesced);
    return () => video.removeEventListener("seeked", onSeekedCoalesced);
  }, [video]);

  // Exact marker jumps: bypass the scrub debounce and correct landing
  // drift once. currentTime sets land on keyframes, so the first 'seeked'
  // may settle up to a segment away; a single corrective set converges to
  // the browser's best precision for the marked second.
  const exactSeekRef = useRef<{
    target: number;
    retries: number;
    timer: number | null;
    settled: () => void;
  } | null>(null);
  const handleSeekExact = (timeSeconds: number) => {
    if (!video) return;
    const target = clampSeek(Math.max(0, timeSeconds));
    const prev = exactSeekRef.current;
    if (prev?.timer) window.clearTimeout(prev.timer);
    if (prev) video.removeEventListener("seeked", prev.settled);
    const st: { target: number; retries: number; timer: number | null; settled: () => void } = {
      target,
      retries: 0,
      timer: null,
      settled: () => {
        const cur = exactSeekRef.current;
        if (cur !== st || !video) return;
        if (Math.abs(video.currentTime - target) > 0.4 && cur.retries < 1) {
          cur.retries += 1;
          try {
            video.currentTime = target;
          } catch {
            // ignore seek failures during source swap
          }
          return;
        }
        if (st.timer) window.clearTimeout(st.timer);
        video.removeEventListener("seeked", st.settled);
        if (exactSeekRef.current === st) exactSeekRef.current = null;
      },
    };
    exactSeekRef.current = st;
    st.timer = window.setTimeout(() => {
      video.removeEventListener("seeked", st.settled);
      if (exactSeekRef.current === st) exactSeekRef.current = null;
    }, 4000);
    video.addEventListener("seeked", st.settled);
    try {
      video.currentTime = target;
    } catch {
      // ignore seek failures during source swap
    }
    armHideTimer();
  };

  const toggleFullscreen = () => {    if (!video) return;
    type WebkitVideo = HTMLVideoElement & {
      webkitEnterFullscreen?: () => void;
      webkitExitFullscreen?: () => void;
    };
    type WebkitDoc = Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => void;
    };
    const doc = document as WebkitDoc;
    const vid = video as WebkitVideo;
    const inFullscreen = !!document.fullscreenElement || !!doc.webkitFullscreenElement;
    if (!inFullscreen) {
      // Best-effort landscape on phones/tablets (Android Chrome, iPad
      // Safari) — failure must never block the fullscreen request itself.
      try {
        const orient = screen.orientation as ScreenOrientation & {
          lock?: (o: "landscape") => Promise<void>;
        };
        void orient.lock?.("landscape").catch(() => undefined);
      } catch {
        // ignore — orientation lock is optional
      }
      // iPhone Safari has no element fullscreen: fall back to the native
      // video presentation instead of failing silently.
      const fallback = () => {
        try {
          vid.webkitEnterFullscreen?.();
        } catch {
          // ignore — no fullscreen avenue on this engine
        }
      };
      const target = (video.closest("main") || video.parentElement) as HTMLElement | null;
      let pending: Promise<void> | undefined;
      try {
        const result = target?.requestFullscreen() as unknown;
        if (result instanceof Promise) pending = result as Promise<void>;
      } catch {
        // ignore — handled by the fallback below
      }
      if (pending) void pending.catch(fallback);
      else if (!target) fallback();
    } else {
      try {
        const orient = screen.orientation as ScreenOrientation & { unlock?: () => void };
        orient.unlock?.();
      } catch {
        // ignore — orientation lock is optional
      }
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
      } else {
        // iPhone native presentation — standard exit is a no-op here.
        try {
          (doc.webkitExitFullscreen?.call(document) as unknown) as void;
        } catch {
          // ignore
        }
        try {
          vid.webkitExitFullscreen?.();
        } catch {
          // ignore
        }
      }
    }
  };

  return (
    <div
      className={`absolute inset-0 z-30 flex flex-col justify-between select-none ${
        suppressControls
          ? "pointer-events-none opacity-0"
          : controlsVisible
          ? "cursor-default"
          : "cursor-none"
      }`}
      onPointerMove={suppressControls ? undefined : resetHideTimer}
    >
      <div
        className="absolute inset-0 z-0"
        onClick={(e) => {
          if (suppressControls) return;
          const isTouch =
            ("pointerType" in e.nativeEvent && (e.nativeEvent as PointerEvent).pointerType === "touch") ||
            (typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches);
          if (isTouch) {
            setIsVisible((prev) => !prev);
            resetHideTimer();
            return;
          }
          onTogglePlay();
        }}
      />

      {/* Top ambient gradient scrim */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-black/85 via-black/40 to-transparent transition-opacity duration-150 ease-out ${
          controlsVisible ? "opacity-100" : "opacity-0"
        }`}
      />

      {/* Bottom ambient gradient scrim */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 bottom-0 h-44 bg-gradient-to-t from-black/95 via-black/60 to-transparent transition-opacity duration-150 ease-out ${
          controlsVisible ? "opacity-100" : "opacity-0"
        }`}
      />

      {/* Top Bar (Back Button — hidden in inline preview embeds) */}
      <div
        className={`relative z-10 flex items-center justify-between px-6 pt-5 transition-opacity duration-150 ease-out ${
          controlsVisible ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        {!hideBack &&
          (onBackClick ? (
            <button
              type="button"
              onClick={onBackClick}
              className="sr-focusable inline-flex items-center gap-1.5 rounded-[8px] bg-[#141414] border border-[#333333] px-3.5 py-1.5 font-sans text-xs font-medium text-white/90 transition-colors duration-150 ease-out hover:bg-[#242424] hover:text-white"
            >
              <ChevronLeft className="h-4 w-4" />
              <span>Close preview</span>
            </button>
          ) : (
            <Link
              href="/"
              className="sr-focusable inline-flex items-center gap-1.5 rounded-[8px] bg-[#141414] border border-[#333333] px-3.5 py-1.5 font-sans text-xs font-medium text-white/90 transition-colors duration-150 ease-out hover:bg-[#242424] hover:text-white"
            >
              <ChevronLeft className="h-4 w-4" />
              <span>Back to browse</span>
            </Link>
          ))}
      </div>

      {/* Center Play/Pause Floating Button */}
      <button
        type="button"
        onClick={onTogglePlay}
        className={`absolute left-1/2 top-1/2 z-10 flex h-20 w-20 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/80 border border-white/20 text-white shadow-2xl transition-all duration-150 ease-out hover:bg-black/95 hover:scale-105 active:scale-95 ${
          controlsVisible ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
        aria-label={isPlaying ? "Pause" : "Play"}
      >
        {isPlaying ? (
          <Pause className="h-8 w-8 fill-white" />
        ) : (
          <Play className="ml-1 h-8 w-8 fill-white" />
        )}
      </button>

      {/* Stalled / Buffering Indicator (NO spinning wheel) */}
      {isStalled && (
        <div className="pointer-events-none absolute top-7 left-1/2 z-40 -translate-x-1/2 flex items-center gap-2 rounded-[8px] border border-[#333333] bg-[#141414] px-3.5 py-1.5 text-xs font-sans text-white/90 shadow-xl">
          <span className="h-2 w-2 rounded-full bg-[#E60023]" />
          <span>Buffering stream...</span>
        </div>
      )}

      {/* Post Credit Cut Scene Countdown Pill */}
      <PostCreditStingerPill
        currentTime={currentTime}
        creditsStart={creditsStart}
        postCreditStingers={postCreditStingers}
        isControlsVisible={controlsVisible}
        onJump={handleSeek}
      />

      {/* Bottom Transport Controls */}
      <div
        className={`relative z-10 px-6 pb-6 transition-opacity duration-150 ease-out ${
          controlsVisible ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        <SeekTimeline
          currentTime={currentTime}
          duration={duration}
          buffered={bufferedRanges}
          thumbnailVttUrl={thumbnailVttUrl}
          video={video}
          onSeek={handleSeek}
          onSeekExact={handleSeekExact}
          sceneTimes={timelineMarkers?.map((m) => m.time)}
          markers={timelineMarkers}
        />

        <div className="relative mt-3 flex items-center justify-between gap-4 text-white">
          {/* Left Cluster: Play, Skip, Volume, Timecode */}
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={onTogglePlay}
              className="sr-focusable flex h-10 w-10 items-center justify-center rounded-full bg-white text-black transition-colors duration-150 ease-out hover:bg-[#E8E8E8] shadow-md"
              aria-label={isPlaying ? "Pause" : "Play"}
            >
              {isPlaying ? (
                <Pause className="h-5 w-5 fill-black" />
              ) : (
                <Play className="ml-0.5 h-5 w-5 fill-black" />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                if (!video) return;
                let base = currentTime;
                try {
                  base = video.currentTime;
                } catch {
                  // fall back to state
                }
                handleSeek(Math.max(0, base - 10));
              }}
              className="sr-focusable rounded-full p-2 text-white/75 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white"
              aria-label="Back 10 seconds"
            >
              <RotateCcw className="h-4.5 w-4.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (!video) return;
                let base = currentTime;
                let dur = duration;
                try {
                  base = video.currentTime;
                  if (Number.isFinite(video.duration)) dur = video.duration;
                } catch {
                  // fall back to state
                }
                handleSeek(Math.min(dur, base + 10));
              }}
              className="sr-focusable rounded-full p-2 text-white/75 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white"
              aria-label="Forward 10 seconds"
            >
              <RotateCw className="h-4.5 w-4.5" />
            </button>

            {/* Custom Vertical Volume Control */}
            <VerticalVolumeControl
              video={video}
              volume={volume}
              isMuted={isMuted}
            />

            <span className="tnum ml-1 font-sans text-xs text-white/80 font-medium">
              {formatTime(currentTime)}
              <span className="text-white/40"> / {formatTime(duration)}</span>
            </span>
          </div>

          {/* Center Cluster: Clean Title (omitted in minimal transport) */}
          {!minimalTransport && (
            <div className="pointer-events-none absolute left-1/2 top-1/2 hidden max-w-[36%] -translate-x-1/2 -translate-y-1/2 truncate text-center font-sans text-sm font-semibold text-white/90 sm:block">
              {title}
            </div>
          )}

          {/* Right Cluster: Preview capture, Subtitles, Quality, Stats, Help, Fullscreen */}
          <div className="flex items-center gap-1">
            {onCaptureTime && (
              <>
                <button
                  type="button"
                  onClick={() => onCaptureTime(currentTime, "credits")}
                  className="sr-focusable mr-1 flex items-center gap-1.5 rounded-[6px] border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 font-sans text-[11px] font-semibold text-emerald-300 transition-colors outline-none hover:bg-emerald-500/20"
                >
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  Mark credits
                </button>
                {showStingerCapture && (
                  <button
                    type="button"
                    onClick={() => onCaptureTime(currentTime, "stinger")}
                    className="sr-focusable mr-1 flex items-center gap-1.5 rounded-[6px] border border-violet-500/40 bg-violet-500/10 px-2.5 py-1.5 font-sans text-[11px] font-semibold text-violet-300 transition-colors outline-none hover:bg-violet-500/20"
                  >
                    <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-violet-400" />
                    Mark stinger
                  </button>
                )}
              </>
            )}
            {subtitleTracks.length > 0 && (
              <SubtitleMenu
                tracks={subtitleTracks}
                onSelectTrack={onSelectSubtitleTrack}
                offsetMs={subtitleOffsetMs}
                onOffsetChange={onSubtitleOffsetChange}
                open={openMenu === "subtitles"}
                onToggle={() => setOpenMenu((prev) => (prev === "subtitles" ? null : "subtitles"))}
                onClose={() => setOpenMenu(null)}
              />
            )}

            {!minimalTransport && (
              <QualityMenu
                currentFamily={(family as MediaFamily | null) ?? null}
                familyLevels={familyLevels}
                availableFamilies={availableFamilies}
                locked={lockedQuality}
                pending={pendingQuality}
                onSelectAuto={onSelectAuto}
                onSelectLevel={onSelectQualityLevel}
                open={openMenu === "quality"}
                onToggle={() => setOpenMenu((prev) => (prev === "quality" ? null : "quality"))}
                onClose={() => setOpenMenu(null)}
              />
            )}


            {/* Keyboard shortcuts HUD toggle (omitted in minimal transport) */}
            {!minimalTransport && (
              <button
                type="button"
                onClick={() => setShowKeyboardHelp(true)}
                className="sr-focusable rounded-full p-2 text-white/75 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white"
                aria-label="Keyboard shortcuts"
              >
                <HelpCircle className="h-4 w-4" />
              </button>
            )}

            {/* Fullscreen */}
            <button
              type="button"
              onClick={toggleFullscreen}
              className="sr-focusable rounded-full p-2 text-white/75 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white"
              aria-label="Toggle fullscreen"
            >
              {isFullscreen ? <Minimize className="h-4.5 w-4.5" /> : <Maximize className="h-4.5 w-4.5" />}
            </button>
          </div>
        </div>
      </div>

      {/* Keyboard Shortcuts Dialog */}
      <KeyboardHelpHUD
        isOpen={showKeyboardHelp}
        onClose={() => setShowKeyboardHelp(false)}
      />
    </div>
  );
}
