"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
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
      // Escape closes stats overlay first, then exits fullscreen.
      if (e.key === "Escape") {
        onToggleStats?.();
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
  }, [video, onTogglePlay, onToggleStats]);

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

  return (
    <div
      className={`absolute inset-0 z-30 flex flex-col justify-between select-none ${
        isVisible || !isPlaying ? "cursor-default" : "cursor-none"
      }`}
      onPointerMove={resetHideTimer}
    >
      <div className="absolute inset-0 z-0" onClick={onTogglePlay} />
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-0 h-20 bg-black/55 transition-opacity duration-150 ease-out ${
          isVisible || !isPlaying ? "opacity-100" : "opacity-0"
        }`}
      />
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 bottom-0 h-[120px] bg-black/65 transition-opacity duration-150 ease-out ${
          isVisible || !isPlaying ? "opacity-100" : "opacity-0"
        }`}
      />

      <div
        className={`relative z-10 flex items-start justify-start px-6 pt-5 transition-opacity duration-150 ease-out ${
          isVisible || !isPlaying ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        <Link
          href="/"
          className="sr-focusable inline-flex items-center gap-1.5 rounded-md bg-[#222222] px-3 py-1.5 font-sans text-[13px] font-medium text-white/80 transition-colors duration-150 ease-out hover:bg-[#2A2A2A] hover:text-white"
        >
          <ChevronLeft className="h-4 w-4" />
          Back
        </Link>
      </div>

      <button
        type="button"
        onClick={onTogglePlay}
        className={`absolute left-1/2 top-1/2 z-10 flex h-20 w-20 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white/10 text-white transition-opacity duration-150 ease-out hover:bg-white/20 ${
          isPlaying && !isVisible ? "opacity-0 pointer-events-none" : "opacity-100"
        }`}
        aria-label={isPlaying ? "Pause" : "Play"}
      >
        {isPlaying ? <Pause className="h-8 w-8 fill-white" /> : <Play className="ml-1 h-8 w-8 fill-white" />}
      </button>

      <div
        className={`relative z-10 px-6 pb-5 transition-opacity duration-150 ease-out ${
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
          <div className="pointer-events-none absolute left-1/2 top-1/2 hidden max-w-[36%] -translate-x-1/2 -translate-y-1/2 truncate text-center font-sans text-sm font-medium text-white/90 sm:block">
            {title}
          </div>
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={onTogglePlay}
              className="sr-focusable flex h-11 w-11 items-center justify-center rounded-full bg-white text-black transition-colors duration-150 ease-out hover:bg-[#E8E8E8]"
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
              title="Back 10 seconds"
            >
              <RotateCcw className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={() => handleSeek(Math.min(duration, currentTime + 10))}
              className="sr-focusable rounded-full p-2 text-white/75 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white"
              title="Forward 10 seconds"
            >
              <RotateCw className="h-5 w-5" />
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (video) video.muted = !video.muted;
                }}
                className="sr-focusable rounded-full p-2 text-white/75 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white"
                title="Mute"
                aria-label={isMuted ? "Unmute" : "Mute"}
              >
                {isMuted || volume === 0 ? (
                  <VolumeX className="h-5 w-5" />
                ) : (
                  <Volume2 className="h-5 w-5" />
                )}
              </button>
              <div className="w-24">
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

            <span className="tnum ml-1 font-sans text-xs text-white/70">
              {formatTime(currentTime)}
              <span className="text-white/35"> / {formatTime(duration)}</span>
            </span>
          </div>

          <div className="flex items-center gap-1.5">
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

            <button
              type="button"
              onClick={toggleFullscreen}
              className="sr-focusable rounded-full p-2 text-white/75 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white"
              title="Fullscreen"
            >
              {isFullscreen ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
