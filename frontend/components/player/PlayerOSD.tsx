"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  BarChart2,
  ChevronLeft,
  HelpCircle,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from "lucide-react";
import { SeekTimeline } from "./SeekTimeline";
import { Slider } from "@/components/primitives/Slider";
import { SubtitleMenu, type SubtitleTrackOption } from "./SubtitleMenu";
import { QualityMenu, type LockedQuality, type QualityLevel } from "./QualityMenu";
import { KeyboardHelpHUD } from "./KeyboardHelpHUD";
import type { MediaFamily } from "@/types/v3";

interface PlayerOSDProps {
  title: string;
  video: HTMLVideoElement | null;
  isPlaying: boolean;
  onTogglePlay: () => void;
  thumbnailVttUrl?: string | null;
  subtitleTracks: SubtitleTrackOption[];
  onSelectSubtitleTrack: (index: number) => void;
  subtitleOffsetMs: number;
  onSubtitleOffsetChange: (offsetMs: number) => void;
  lockedQuality: LockedQuality | null;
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
  subtitleOffsetMs,
  onSubtitleOffsetChange,
  lockedQuality,
  familyLevels,
  availableFamilies,
  onSelectAuto,
  onSelectQualityLevel,
  family,
  onVisibilityChange,
  onToggleStats,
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

  useEffect(() => {
    onVisibilityChange?.(isVisible);
  }, [isVisible, onVisibilityChange]);

  const resetHideTimer = () => {
    setIsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = null;
    // Never auto-hide over a stall: a "playing" element with no data flow
    // looks identical to a frozen app.
    if (isPlaying && !isStalled) {
      hideTimerRef.current = window.setTimeout(() => {
        setIsVisible(false);
      }, 2800);
    }
  };

  // Arm the auto-hide timer on mount / when playback starts so the OSD is
  // never pinned on screen, and always release it on unmount.
  useEffect(() => {
    if (isPlaying && !isStalled) {
      resetHideTimer();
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
  }, [isPlaying, isStalled]);

  useEffect(() => {
    if (!video) return;

    const syncBuffered = () => {
      const ranges: { start: number; end: number }[] = [];
      for (let i = 0; i < video.buffered.length; i++) {
        ranges.push({
          start: video.buffered.start(i),
          end: video.buffered.end(i),
        });
      }
      setBufferedRanges(ranges);
    };

    const handleTimeUpdate = () => {
      setCurrentTime(video.currentTime);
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
      setIsFullscreen(!!document.fullscreenElement);
    };

    video.addEventListener("timeupdate", handleTimeUpdate);
    video.addEventListener("progress", syncBuffered);
    video.addEventListener("seeked", syncBuffered);
    video.addEventListener("loadedmetadata", syncBuffered);
    video.addEventListener("durationchange", handleDurationChange);
    video.addEventListener("volumechange", handleVolumeChange);
    document.addEventListener("fullscreenchange", handleFullscreenChange);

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
      // Escape closes modal overlays first, then stats, then exits fullscreen.
      if (e.key === "Escape") {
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
      resetHideTimer();

      switch (e.key.toLowerCase()) {
        case " ":
        case "k":
          e.preventDefault();
          onTogglePlay();
          break;
        case "j":
        case "arrowleft":
          e.preventDefault();
          video.currentTime = Math.max(0, video.currentTime - 10);
          break;
        case "l":
        case "arrowright":
          e.preventDefault();
          video.currentTime = Math.min(video.duration || Infinity, video.currentTime + 10);
          break;
        case "arrowup":
          e.preventDefault();
          video.volume = Math.min(1, video.volume + 0.1);
          video.muted = false;
          break;
        case "arrowdown":
          e.preventDefault();
          video.volume = Math.max(0, video.volume - 0.1);
          break;
        case "m":
          e.preventDefault();
          video.muted = !video.muted;
          break;
        case "c":
          e.preventDefault();
          if (subtitleTracks.length > 0) {
            const isSubOn = subtitleTracks.some((t) => t.active && t.index !== -1);
            onSelectSubtitleTrack(isSubOn ? -1 : 0);
          }
          break;
        case "f":
          e.preventDefault();
          if (!document.fullscreenElement) {
            void video.parentElement?.requestFullscreen().catch(() => undefined);
          } else {
            void document.exitFullscreen().catch(() => undefined);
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
  }, [video, onTogglePlay, onToggleStats, showKeyboardHelp, subtitleTracks, onSelectSubtitleTrack]);

  const handleSeek = (timeSeconds: number) => {
    if (!video) return;
    video.currentTime = timeSeconds;
    resetHideTimer();
  };

  const toggleFullscreen = () => {
    if (!video) return;
    if (!document.fullscreenElement) {
      // iPhone Safari has no element fullscreen: fall back to the native
      // video presentation instead of failing silently.
      const fallback = () => {
        try {
          (video as unknown as { webkitEnterFullscreen?: () => void }).webkitEnterFullscreen?.();
        } catch {
          // ignore — no fullscreen avenue on this engine
        }
      };
      let pending: Promise<void> | undefined;
      try {
        const result = video.parentElement?.requestFullscreen() as unknown;
        if (result instanceof Promise) pending = result as Promise<void>;
      } catch {
        // ignore — handled by the fallback below
      }
      if (pending) void pending.catch(fallback);
      else fallback();
    } else {
      void document.exitFullscreen().catch(() => undefined);
    }
  };

  const isDolbyVision = family?.toLowerCase().includes("dv") || false;
  const isHdr = family?.toLowerCase().includes("hdr") || false;

  return (
    <div
      className={`absolute inset-0 z-30 flex flex-col justify-between select-none ${
        isVisible || !isPlaying ? "cursor-default" : "cursor-none"
      }`}
      onPointerMove={resetHideTimer}
    >
      <div className="absolute inset-0 z-0" onClick={onTogglePlay} />

      {/* Top ambient gradient scrim */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-black/85 via-black/40 to-transparent transition-opacity duration-150 ease-out ${
          isVisible || !isPlaying ? "opacity-100" : "opacity-0"
        }`}
      />

      {/* Bottom ambient gradient scrim */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 bottom-0 h-44 bg-gradient-to-t from-black/95 via-black/60 to-transparent transition-opacity duration-150 ease-out ${
          isVisible || !isPlaying ? "opacity-100" : "opacity-0"
        }`}
      />

      {/* Top Bar (Back Button) */}
      <div
        className={`relative z-10 flex items-center justify-between px-6 pt-5 transition-opacity duration-150 ease-out ${
          isVisible || !isPlaying ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        <Link
          href="/"
          className="sr-focusable inline-flex items-center gap-1.5 rounded-full bg-[#141414]/80 border border-[#333333] px-3.5 py-1.5 font-sans text-xs font-medium text-white/90 backdrop-blur-sm transition-colors duration-150 ease-out hover:bg-[#242424] hover:text-white"
        >
          <ChevronLeft className="h-4 w-4" />
          <span>Back to browse</span>
        </Link>
      </div>

      {/* Center Play/Pause Floating Button */}
      <button
        type="button"
        onClick={onTogglePlay}
        className={`absolute left-1/2 top-1/2 z-10 flex h-20 w-20 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 border border-white/20 text-white backdrop-blur-sm shadow-2xl transition-all duration-150 ease-out hover:bg-black/80 hover:scale-105 active:scale-95 ${
          isPlaying && !isVisible ? "opacity-0 pointer-events-none" : "opacity-100"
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
        <div className="pointer-events-none absolute top-7 left-1/2 z-40 -translate-x-1/2 flex items-center gap-2 rounded-full border border-[#333333] bg-[#141414]/90 px-3.5 py-1.5 text-xs font-sans text-white/90 shadow-xl backdrop-blur-sm">
          <span className="h-2 w-2 rounded-full bg-[#E60023]" />
          <span>Buffering stream...</span>
        </div>
      )}

      {/* Bottom Transport Controls */}
      <div
        className={`relative z-10 px-6 pb-6 transition-opacity duration-150 ease-out ${
          isVisible || !isPlaying ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        <SeekTimeline
          currentTime={currentTime}
          duration={duration}
          buffered={bufferedRanges}
          thumbnailVttUrl={thumbnailVttUrl}
          onSeek={handleSeek}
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
              onClick={() => handleSeek(Math.max(0, currentTime - 10))}
              className="sr-focusable rounded-full p-2 text-white/75 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white"
              title="Back 10 seconds (J or Left Arrow)"
            >
              <RotateCcw className="h-4.5 w-4.5" />
            </button>
            <button
              type="button"
              onClick={() => handleSeek(Math.min(duration, currentTime + 10))}
              className="sr-focusable rounded-full p-2 text-white/75 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white"
              title="Forward 10 seconds (L or Right Arrow)"
            >
              <RotateCw className="h-4.5 w-4.5" />
            </button>

            {/* Volume control with expanding slider */}
            <div className="group/vol flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  if (video) video.muted = !video.muted;
                }}
                className="sr-focusable rounded-full p-2 text-white/75 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white"
                title="Mute (M)"
                aria-label={isMuted ? "Unmute" : "Mute"}
              >
                {isMuted || volume === 0 ? (
                  <VolumeX className="h-4.5 w-4.5" />
                ) : (
                  <Volume2 className="h-4.5 w-4.5" />
                )}
              </button>
              <div className="w-20 sm:w-24">
                <Slider
                  value={isMuted ? 0 : volume}
                  min={0}
                  max={1}
                  step={0.05}
                  onChange={(next) => {
                    if (video) {
                      video.volume = next;
                      video.muted = false;
                    }
                  }}
                  ariaLabel="Volume"
                  variant="overlay"
                />
              </div>
            </div>

            <span className="tnum ml-1 font-sans text-xs text-white/80 font-medium">
              {formatTime(currentTime)}
              <span className="text-white/40"> / {formatTime(duration)}</span>
            </span>
          </div>

          {/* Center Cluster: Title & Format Chips */}
          <div className="pointer-events-none absolute left-1/2 top-1/2 hidden max-w-[36%] -translate-x-1/2 -translate-y-1/2 flex-col items-center truncate text-center sm:flex">
            <span className="truncate font-sans text-sm font-semibold text-white/90">
              {title}
            </span>
            <div className="mt-1 flex items-center gap-1.5 text-[10px] font-medium text-white/70">
              <span className="rounded-full border border-white/20 bg-white/5 px-2 py-0.5 tracking-wide">
                4K
              </span>
              <span className="rounded-full border border-white/20 bg-white/5 px-2 py-0.5 tracking-wide">
                {isDolbyVision ? "DOLBY VISION" : isHdr ? "HDR10" : "SDR"}
              </span>
              <span className="rounded-full border border-white/20 bg-white/5 px-2 py-0.5 tracking-wide">
                5.1 AUDIO
              </span>
            </div>
          </div>

          {/* Right Cluster: Subtitles, Quality, Stats, Help, Fullscreen */}
          <div className="flex items-center gap-1">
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

            <QualityMenu
              currentFamily={(family as MediaFamily | null) ?? null}
              familyLevels={familyLevels}
              availableFamilies={availableFamilies}
              locked={lockedQuality}
              onSelectAuto={onSelectAuto}
              onSelectLevel={onSelectQualityLevel}
              open={openMenu === "quality"}
              onToggle={() => setOpenMenu((prev) => (prev === "quality" ? null : "quality"))}
              onClose={() => setOpenMenu(null)}
            />

            {/* Stats for nerds toggle */}
            <button
              type="button"
              onClick={onToggleStats}
              className="sr-focusable rounded-full p-2 text-white/75 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white"
              title="Stats for nerds (.)"
              aria-label="Stats for nerds"
            >
              <BarChart2 className="h-4 w-4" />
            </button>

            {/* Keyboard shortcuts HUD toggle */}
            <button
              type="button"
              onClick={() => setShowKeyboardHelp(true)}
              className="sr-focusable rounded-full p-2 text-white/75 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white"
              title="Keyboard shortcuts (?)"
              aria-label="Keyboard shortcuts"
            >
              <HelpCircle className="h-4 w-4" />
            </button>

            {/* Fullscreen */}
            <button
              type="button"
              onClick={toggleFullscreen}
              className="sr-focusable rounded-full p-2 text-white/75 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white"
              title="Fullscreen (F)"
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
