"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CapabilityProbe } from "@/core/playback/CapabilityProbe";
import { PlaybackManager } from "@/core/playback/PlaybackManager";
import { getPlaybackHandle } from "@/core/playback/playbackHandle";
import {
  createPlaybackSessionId,
  fetchWatchProgress,
  recordPlaybackTelemetry,
  saveWatchProgress,
} from "@/core/playback/watchState";
import type { PlaybackSource } from "@/types/v3";
import { PlayerOSD } from "./PlayerOSD";
import type { SubtitleTrackOption } from "./SubtitleMenu";
import type { QualityLevel } from "./QualityMenu";
import { SubtitleOverlay } from "./SubtitleOverlay";
import { StatsForNerds } from "./StatsForNerds";

const SAVE_INTERVAL_SECONDS = 5;

// Fallback ladder shown from frame 0 until the manifest is parsed and the
// real rung list arrives via the "hls-levels" event. Matches the offline
// planner ladder (h264) so indices stay stable when real levels land.
const DEFAULT_LADDER: QualityLevel[] = [
  { index: 0, height: 480, width: 854, bitrate: 2_600_000, name: "480p" },
  { index: 1, height: 720, width: 1280, bitrate: 5_700_000, name: "720p" },
  { index: 2, height: 1080, width: 1920, bitrate: 12_900_000, name: "1080p" },
  { index: 3, height: 1440, width: 2560, bitrate: 16_000_000, name: "1440p" },
  { index: 4, height: 2160, width: 3840, bitrate: 16_000_000, name: "2160p" },
];

export type AbrToast = {
  key: number;
  height: number;
  bitrate?: number;
  auto: boolean;
};

export function PlayerShell({ source }: { source: PlaybackSource }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  // Live element state — children receive a real element, never a stale null.
  // videoRef.current is null during first render, so mirror it into state.
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const [mode, setMode] = useState("Detecting playback capability…");
  const [isPlaying, setIsPlaying] = useState(false);
  const [isOsdVisible, setIsOsdVisible] = useState(true);
  const [showStats, setShowStats] = useState(false);
  const [abrToast, setAbrToast] = useState<AbrToast | null>(null);

  // Subtitle state: default to Track 0 (English) when subtitles are present
  const hasSubtitles =
    (source.subtitles && source.subtitles.length > 0) ||
    source.subtitleUrls.length > 0;
  const [activeSubtitleIndex, setActiveSubtitleIndex] = useState(
    hasSubtitles ? 0 : -1,
  );
  const [subtitleOffsetMs, setSubtitleOffsetMs] = useState(0);

  // Quality state: initialize with full ladder so selector is persistent from frame 0
  const [qualityLevels, setQualityLevels] = useState<QualityLevel[]>(DEFAULT_LADDER);
  const [currentQualityLevel, setCurrentQualityLevel] = useState(-1); // -1 is Auto
  const [activeHeight, setActiveHeight] = useState<number | undefined>(undefined);
  const [activeBitrate, setActiveBitrate] = useState<number | undefined>(undefined);

  const attachVideoRef = useCallback((el: HTMLVideoElement | null) => {
    videoRef.current = el;
    setVideoEl(el);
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
      if (!force && video.currentTime - lastSavedPosition < SAVE_INTERVAL_SECONDS) return;
      lastSavedPosition = video.currentTime;
      void saveWatchProgress(
        source.assetId,
        video.currentTime,
        video.duration,
        video.ended,
      ).catch(() => undefined);
    };

    const onLoadedMetadata = () => {
      if (resumePosition !== null && video.duration > 0) {
        if (resumePosition < video.duration - 1) {
          video.currentTime = resumePosition;
        }
        resumePosition = null;
      }
      if (video.videoHeight > 0) {
        setActiveHeight(video.videoHeight);
      }
    };

    const onTimeUpdate = () => persist();
    const onPlay = () => {
      setIsPlaying(true);
      telemetry("play");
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

    const onHlsLevels = (e: Event) => {
      const custom = e as CustomEvent<{ levels: QualityLevel[] }>;
      if (custom.detail?.levels) {
        setQualityLevels(custom.detail.levels);
      }
    };
    const onHlsLevelSwitched = (e: Event) => {
      const custom = e as CustomEvent<{ height: number; bitrate: number; levelIndex: number; auto: boolean }>;
      if (custom.detail) {
        setActiveHeight(custom.detail.height);
        setActiveBitrate(custom.detail.bitrate);
        // Surface quality activity so both auto shifts AND manual locks
        // are visible — the video definitely changed when this fires.
        setAbrToast({
          key: Date.now(),
          height: custom.detail.height,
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
    video.addEventListener("hls-levels", onHlsLevels);
    video.addEventListener("hls-level-switched", onHlsLevelSwitched);

    // Hydrate watch progress
    void fetchWatchProgress(source.assetId)
      .then((progress) => {
        if (disposed) return;
        hydrated = true;
        if (progress && !progress.completed) {
          resumePosition = progress.position_seconds;
          if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
            onLoadedMetadata();
          }
        }
      })
      .catch(() => {
        if (!disposed) {
          hydrated = true;
        }
      });

    // Qualify capability and attach player
    void CapabilityProbe.qualify(video)
      .then((capability) =>
        manager.attach(video, source, capability).then((family) => ({ capability, family }))
      )
      .then(({ capability, family }) => {
        if (disposed) return;
        setMode(family ? `${capability.modeLabel} · ${family}` : capability.modeLabel);
        // A viewer who reaches the player came to watch — start immediately
        // instead of idling on a paused first frame. ?autoplay=1 is set by
        // every Play entry point; user gesture unlocks sound.
        try {
          const params = new URLSearchParams(window.location.search);
          if (params.get("autoplay") === "1" && video.paused) {
            void video.play().catch(() => undefined);
          }
        } catch {
          // ignore (non-browser context)
        }
      })
      .catch(() => {
        if (!disposed) setMode("Playback unavailable");
      });

    return () => {
      disposed = true;
      persist(true);
      manager.detach(video);
      video.removeEventListener("loadedmetadata", onLoadedMetadata);
      video.removeEventListener("timeupdate", onTimeUpdate);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("seeking", onSeeking);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("hls-levels", onHlsLevels);
      video.removeEventListener("hls-level-switched", onHlsLevelSwitched);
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
      void video.play().catch(() => undefined);
    } else {
      video.pause();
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
    const video = videoRef.current;
    if (!video) return;
    // Suppress browser native text track rendering to avoid dark background boxes
    for (let i = 0; i < video.textTracks.length; i++) {
      video.textTracks[i].mode = "hidden";
    }
  };

  const handleSubtitleOffsetChange = (newOffsetMs: number) => {
    setSubtitleOffsetMs(newOffsetMs);
  };

  const handleSelectQualityLevel = (levelIndex: number) => {
    setCurrentQualityLevel(levelIndex);
    const video = videoRef.current;
    if (!video) return;
    // Route through the engine-agnostic handle so manual locks work on
    // BOTH hls.js (Chrome/Firefox) and native HLS (Safari).
    const handle = getPlaybackHandle(video);
    if (handle) {
      handle.setQualityLevel(levelIndex);
      return;
    }
    // Fallback for the brief window before the handle is installed.
    const hls = (video as unknown as { _hls?: {
      currentLevel: number;
      loadLevel: number;
      nextAutoLevel: number;
      autoLevelEnabled: boolean;
    } })._hls;
    if (!hls) return;

    if (levelIndex === -1) {
      // Auto mode: let ABR controller decide
      hls.currentLevel = -1;
      hls.nextAutoLevel = -1;
    } else {
      // Manual: lock to the exact level index from MANIFEST_PARSED
      hls.currentLevel = levelIndex;
    }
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
          onClick={togglePlay}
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

        {/* Quality activity toast: auto shifts and manual locks */}
        {abrToast && (currentQualityLevel === -1 || !abrToast.auto) && (
          <div
            key={abrToast.key}
            className="pointer-events-none absolute top-5 left-1/2 z-40 -translate-x-1/2 rounded-full border border-white/10 bg-black/70 px-4 py-1.5 font-mono text-[11px] tabular-nums text-white/85 backdrop-blur-xl animate-fade-in"
          >
            {abrToast.auto ? "Auto → " : "Locked → "}{abrToast.height}p
            {abrToast.bitrate ? ` · ${Math.round(abrToast.bitrate).toLocaleString("en-US")} bps` : ""}
          </div>
        )}

        {/* Manual quality lock badge */}
        {currentQualityLevel !== -1 && (
          <div className="pointer-events-none absolute top-5 left-1/2 z-40 -translate-x-1/2 rounded-full border border-[#E50914]/30 bg-black/70 px-4 py-1.5 font-mono text-[11px] tabular-nums text-[#FF4D55] backdrop-blur-xl">
            Locked {qualityLevels.find((l) => l.index === currentQualityLevel)?.height ?? ""}p · Auto off
          </div>
        )}

        {/* Cinematic OSD Overlay */}
        <PlayerOSD
          title="Cinema Playback"
          modeLabel={mode}
          video={videoEl}
          isPlaying={isPlaying}
          onTogglePlay={togglePlay}
          thumbnailVttUrl={source.thumbnailVttUrl}
          subtitleTracks={subtitleTracks}
          onSelectSubtitleTrack={handleSelectSubtitleTrack}
          subtitleOffsetMs={subtitleOffsetMs}
          onSubtitleOffsetChange={handleSubtitleOffsetChange}
          qualityLevels={qualityLevels}
          currentQualityLevel={currentQualityLevel}
          onSelectQualityLevel={handleSelectQualityLevel}
          activeHeight={activeHeight}
          activeBitrate={activeBitrate}
          onVisibilityChange={setIsOsdVisible}
          onToggleStats={() => setShowStats((prev) => !prev)}
        />
      </div>
    </main>
  );
}
