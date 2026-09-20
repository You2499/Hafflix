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
import { SubtitleMenu, type SubtitleTrackOption } from "./SubtitleMenu";
import { QualityMenu, type QualityLevel } from "./QualityMenu";

interface PlayerOSDProps {
  title: string;
  modeLabel: string;
  video: HTMLVideoElement | null;
  isPlaying: boolean;
  onTogglePlay: () => void;
  thumbnailVttUrl?: string | null;
  subtitleTracks: SubtitleTrackOption[];
  onSelectSubtitleTrack: (index: number) => void;
  subtitleOffsetMs: number;
  onSubtitleOffsetChange: (offsetMs: number) => void;
  qualityLevels: QualityLevel[];
  currentQualityLevel: number;
  onSelectQualityLevel: (index: number) => void;
  activeHeight?: number;
  activeBitrate?: number;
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

function liveQualityBadge(height?: number, bitrate?: number): string {
  if (!height) return "Auto";
  const tier = height >= 2000 ? "4K" : height >= 1300 ? "2K" : height >= 1000 ? "HD" : "SD";
  if (!bitrate) return `${height}p · ${tier}`;
  const mbps = bitrate >= 1_000_000 ? `${(bitrate / 1_000_000).toFixed(1)} Mbps` : `${Math.round(bitrate / 1000)} kbps`;
  return `${height}p · ${tier} · ${mbps}`;
}

export function PlayerOSD({
  title,
  modeLabel,
  video,
  isPlaying,
  onTogglePlay,
  thumbnailVttUrl,
  subtitleTracks,
  onSelectSubtitleTrack,
  subtitleOffsetMs,
  onSubtitleOffsetChange,
  qualityLevels,
  currentQualityLevel,
  onSelectQualityLevel,
  activeHeight,
  activeBitrate,
  onVisibilityChange,
  onToggleStats,
}: PlayerOSDProps) {
  const [isVisible, setIsVisible] = useState(true);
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
    if (isPlaying) {
      hideTimerRef.current = window.setTimeout(() => {
        setIsVisible(false);
      }, 2800);
    }
  };

  // Arm the auto-hide timer on mount / when playback starts so the OSD is
  // never pinned on screen, and always release it on unmount.
  useEffect(() => {
    if (isPlaying) {
      resetHideTimer();
    }
    return () => {
      if (hideTimerRef.current) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };
  }, [isPlaying]);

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
      void video.parentElement?.requestFullscreen().catch(() => undefined);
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
        className={`pointer-events-none absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-black/80 via-black/30 to-transparent transition-opacity duration-300 ${
          isVisible || !isPlaying ? "opacity-100" : "opacity-0"
        }`}
      />
      <div
        className={`pointer-events-none absolute inset-x-0 bottom-0 h-56 bg-gradient-to-t from-black/90 via-black/45 to-transparent transition-opacity duration-300 ${
          isVisible || !isPlaying ? "opacity-100" : "opacity-0"
        }`}
      />

      <div
        className={`relative z-10 flex items-start justify-between px-6 pt-5 transition-opacity duration-300 ${
          isVisible || !isPlaying ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 rounded-full bg-white/8 px-3 py-1.5 text-sm text-white/80 backdrop-blur-md transition hover:bg-white/14 hover:text-white"
        >
          <ChevronLeft className="h-4 w-4" />
          Back
        </Link>
        <div className="max-w-[60%] text-right">
          <div className="truncate text-sm font-medium tracking-wide text-white">{title}</div>
          <div className="mt-1 text-[11px] text-white/45">{modeLabel}</div>
        </div>
      </div>

      <button
        type="button"
        onClick={onTogglePlay}
        className={`absolute left-1/2 top-1/2 z-10 flex h-20 w-20 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white/12 text-white shadow-2xl backdrop-blur-md transition duration-300 hover:bg-white/20 ${
          isPlaying && !isVisible ? "opacity-0 pointer-events-none" : "opacity-100"
        } ${isPlaying ? "scale-95" : "scale-100"}`}
        aria-label={isPlaying ? "Pause" : "Play"}
      >
        {isPlaying ? <Pause className="h-8 w-8 fill-white" /> : <Play className="ml-1 h-8 w-8 fill-white" />}
      </button>

      <div
        className={`relative z-10 px-6 pb-5 transition-opacity duration-300 ${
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

        <div className="mt-3 flex items-center justify-between gap-4 text-white">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={onTogglePlay}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-white text-black transition hover:bg-white/90"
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
              className="rounded-full p-2 text-white/75 transition hover:bg-white/10 hover:text-white"
              title="Back 10s"
            >
              <RotateCcw className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={() => handleSeek(Math.min(duration, currentTime + 10))}
              className="rounded-full p-2 text-white/75 transition hover:bg-white/10 hover:text-white"
              title="Forward 10s"
            >
              <RotateCw className="h-5 w-5" />
            </button>

            <div className="group/volume flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (video) video.muted = !video.muted;
                }}
                className="rounded-full p-2 text-white/75 transition hover:bg-white/10 hover:text-white"
                title="Mute"
              >
                {isMuted || volume === 0 ? (
                  <VolumeX className="h-5 w-5" />
                ) : (
                  <Volume2 className="h-5 w-5" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={(e) => {
                  if (video) {
                    video.volume = parseFloat(e.target.value);
                    video.muted = false;
                  }
                }}
                className="h-1 w-0 cursor-pointer accent-white opacity-0 transition-all duration-200 group-hover/volume:w-24 group-hover/volume:opacity-100"
              />
            </div>

            <span className="ml-1 font-mono text-xs tabular-nums text-white/70">
              {formatTime(currentTime)}
              <span className="text-white/35"> / {formatTime(duration)}</span>
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="hidden rounded-full bg-white/8 px-2.5 py-1 font-mono text-[10px] uppercase tracking-wide text-white/70 sm:inline">
              {liveQualityBadge(activeHeight, activeBitrate)}
            </span>

            {subtitleTracks.length > 0 && (
              <SubtitleMenu
                tracks={subtitleTracks}
                onSelectTrack={onSelectSubtitleTrack}
                offsetMs={subtitleOffsetMs}
                onOffsetChange={onSubtitleOffsetChange}
              />
            )}

            <QualityMenu
              levels={qualityLevels}
              currentLevel={currentQualityLevel}
              onSelectLevel={onSelectQualityLevel}
              activeHeight={activeHeight}
              activeBitrate={activeBitrate}
            />

            <button
              type="button"
              onClick={toggleFullscreen}
              className="rounded-full p-2 text-white/75 transition hover:bg-white/10 hover:text-white"
              title="Fullscreen (F)"
            >
              {isFullscreen ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
