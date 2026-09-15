"use client";

import React, { useState, useRef, useEffect } from "react";
import {
  Play,
  Pause,
  RotateCcw,
  RotateCw,
  Volume2,
  Volume1,
  VolumeX,
  MessageSquare,
  Sparkles,
  Crop,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { SceneCue } from "@/types/cinema";
import { DialoguePresetId } from "@/types/audio-presets";
import { QualityOption } from "@/types/quality";
import { ZeroLagTimelineScrubber } from "./ZeroLagTimelineScrubber";
import { DialogueBoostControl } from "./DialogueBoostControl";
import { QualitySelector } from "./QualitySelector";
import { cn } from "@/lib/utils";

interface PlayerOSDProps {
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  scenes?: SceneCue[];
  thumbnailsVttUrl?: string;
  onTogglePlay: () => void;
  onSeek: (timeSec: number) => void;

  volume: number;
  isMuted: boolean;
  onVolumeChange: (vol: number) => void;
  onToggleMute: () => void;
  dialoguePreset: DialoguePresetId;
  onDialoguePresetChange: (preset: DialoguePresetId) => void;

  // Quality & ABR controls
  qualityLevels?: QualityOption[];
  selectedQualityIndex?: number;
  currentPlayingQualityIndex?: number;
  isAutoQuality?: boolean;
  currentBitrate?: number;
  activeDimensions?: { width: number; height: number };
  onQualityChange?: (levelIndex: number) => void;

  showCaptions: boolean;
  onToggleCaptions: () => void;
  showAmbient: boolean;
  onToggleAmbient: () => void;
  fitMode: "native" | "scope";
  onToggleFitMode: () => void;

  showControls: boolean;
  onUserInteraction: () => void;
}

export const PlayerOSD: React.FC<PlayerOSDProps> = ({
  isPlaying,
  currentTime,
  duration,
  bufferedEnd,
  scenes = [],
  thumbnailsVttUrl,
  onTogglePlay,
  onSeek,
  volume,
  isMuted,
  onVolumeChange,
  onToggleMute,
  dialoguePreset,
  onDialoguePresetChange,
  qualityLevels = [],
  selectedQualityIndex = -1,
  currentPlayingQualityIndex = -1,
  isAutoQuality = true,
  currentBitrate = 0,
  activeDimensions,
  onQualityChange,
  showCaptions,
  onToggleCaptions,
  showAmbient,
  onToggleAmbient,
  fitMode,
  onToggleFitMode,
  showControls,
  onUserInteraction,
}) => {
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener("fullscreenchange", handleFsChange);
    return () => document.removeEventListener("fullscreenchange", handleFsChange);
  }, []);

  const handleToggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  };

  const formatTimecode = (seconds: number) => {
    if (isNaN(seconds) || seconds < 0) return "00:00";
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    if (h > 0) {
      return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    }
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  };

  return (
    <div
      onClick={(e) => {
        e.stopPropagation();
        onUserInteraction();
      }}
      onMouseMove={onUserInteraction}
      className={cn(
        "absolute inset-x-0 bottom-0 z-30 pt-16 pb-4 px-4 sm:px-6 bg-gradient-to-t from-black/90 via-black/40 to-transparent transition-opacity duration-300 ease-out select-none",
        showControls ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
      )}
    >
      {/* 1. Integrated Scrubber with Magnetic Scene Snapping */}
      <ZeroLagTimelineScrubber
        currentTime={currentTime}
        duration={duration}
        bufferedEnd={bufferedEnd}
        scenes={scenes}
        thumbnailsVttUrl={thumbnailsVttUrl}
        onSeek={onSeek}
        className="w-full pb-2"
      />

      {/* 2. Controls Action Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        {/* Left Transport Cluster */}
        <div className="flex items-center space-x-2.5 sm:space-x-3.5">
          {/* Play / Pause Toggle Button */}
          <button
            onClick={onTogglePlay}
            aria-label={isPlaying ? "Pause" : "Play"}
            className="h-10 w-10 rounded-full bg-white text-zinc-950 flex items-center justify-center hover:scale-105 active:scale-95 transition-transform shadow-md"
          >
            {isPlaying ? (
              <Pause className="h-5 w-5 fill-zinc-950" />
            ) : (
              <Play className="h-5 w-5 fill-zinc-950 ml-0.5" />
            )}
          </button>

          {/* Replay -10s */}
          <button
            onClick={() => onSeek(Math.max(0, currentTime - 10))}
            aria-label="Replay 10 seconds"
            className="p-2 rounded-lg text-zinc-300 hover:text-white hover:bg-zinc-800/60 transition-colors"
            title="Rewind 10 seconds (J)"
          >
            <RotateCcw className="h-4 w-4" />
          </button>

          {/* Skip +10s */}
          <button
            onClick={() => onSeek(Math.min(duration, currentTime + 10))}
            aria-label="Skip 10 seconds"
            className="p-2 rounded-lg text-zinc-300 hover:text-white hover:bg-zinc-800/60 transition-colors"
            title="Skip forward 10 seconds (L)"
          >
            <RotateCw className="h-4 w-4" />
          </button>

          {/* Volume with Slider */}
          <div className="flex items-center space-x-2 text-zinc-300 hover:text-white transition-colors bg-zinc-900/60 rounded-lg px-2.5 py-1.5 border border-zinc-800">
            <button
              onClick={onToggleMute}
              aria-label={isMuted ? "Unmute" : "Mute"}
              className="focus:outline-none"
              title="Mute / Unmute (M)"
            >
              {isMuted || volume === 0 ? (
                <VolumeX className="h-4 w-4 text-red-400" />
              ) : volume < 0.5 ? (
                <Volume1 className="h-4 w-4" />
              ) : (
                <Volume2 className="h-4 w-4" />
              )}
            </button>
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={isMuted ? 0 : volume}
              onChange={(e) => onVolumeChange(parseFloat(e.target.value))}
              aria-label="Master Volume"
              className="w-16 sm:w-20 h-1.5 rounded-full bg-zinc-700 accent-white cursor-pointer"
            />
          </div>

          {/* Current & Total Timecode */}
          <div className="font-mono text-xs tabular-nums text-zinc-400 select-none tracking-tight pl-1">
            <span className="text-zinc-200">{formatTimecode(currentTime)}</span>
            <span className="mx-1 text-zinc-600">/</span>
            <span>{formatTimecode(duration)}</span>
          </div>
        </div>

        {/* Right Utility Cluster */}
        <div className="flex items-center space-x-2">
          {/* Quality & ABR Selector */}
          {qualityLevels.length > 0 && onQualityChange && (
            <QualitySelector
              options={qualityLevels}
              selectedLevelIndex={selectedQualityIndex}
              currentPlayingLevelIndex={currentPlayingQualityIndex}
              isAuto={isAutoQuality}
              currentBitrate={currentBitrate}
              activeDimensions={activeDimensions}
              onChange={onQualityChange}
            />
          )}

          {/* Dialogue Boost Discrete Preset Control */}
          <DialogueBoostControl
            value={dialoguePreset}
            onChange={onDialoguePresetChange}
          />

          {/* Subtitles Toggle */}
          <button
            onClick={onToggleCaptions}
            className={cn(
              "p-2 rounded-lg border transition-colors",
              showCaptions
                ? "bg-zinc-800 text-white border-zinc-700"
                : "bg-zinc-900/80 text-zinc-400 border-zinc-800 hover:text-white hover:bg-zinc-800"
            )}
            title="Toggle Subtitles (C)"
            aria-label="Toggle Subtitles"
          >
            <MessageSquare className="h-4 w-4" />
          </button>

          {/* Ambient Bloom Toggle */}
          <button
            onClick={onToggleAmbient}
            className={cn(
              "p-2 rounded-lg border transition-colors",
              showAmbient
                ? "bg-zinc-800 text-white border-zinc-700"
                : "bg-zinc-900/80 text-zinc-400 border-zinc-800 hover:text-white hover:bg-zinc-800"
            )}
            title="Toggle Ambient Bloom Halo"
            aria-label="Toggle Ambient Bloom"
          >
            <Sparkles className="h-4 w-4" />
          </button>

          {/* Scope 2.39:1 / Smart Fit Toggle */}
          <button
            onClick={onToggleFitMode}
            className={cn(
              "flex items-center space-x-1.5 px-2.5 py-2 rounded-lg border transition-colors text-xs font-medium",
              fitMode === "scope"
                ? "bg-zinc-800 text-white border-zinc-700"
                : "bg-zinc-900/80 text-zinc-400 border-zinc-800 hover:text-white hover:bg-zinc-800"
            )}
            title="Scope Mode 2.39:1 (Z)"
            aria-label="Toggle Video Fit Mode"
          >
            <Crop className="h-4 w-4" />
            <span className="font-mono text-[11px] hidden md:inline">
              {fitMode === "scope" ? "2.39:1" : "Fit"}
            </span>
          </button>

          {/* Fullscreen Toggle */}
          <button
            onClick={handleToggleFullscreen}
            className="p-2 rounded-lg border border-zinc-800 bg-zinc-900/80 text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors"
            title={isFullscreen ? "Exit Fullscreen (F)" : "Fullscreen (F)"}
            aria-label="Toggle Fullscreen"
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </div>
  );
};
