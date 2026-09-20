// frontend/components/CinemaPlayer.tsx
"use client";

import React, { useEffect, useRef, useState, useCallback } from "react";
import { useHlsPlayer } from "@/hooks/useHlsPlayer";
import { AmbientBloomRenderer } from "./AmbientBloomRenderer";
import { KineticCaptionEngine } from "./KineticCaptionEngine";
import { CinemaHeader } from "./CinemaHeader";
import { PlayerOSD } from "./PlayerOSD";
import { CinemaStandby } from "./CinemaStandby";
import { CinemaHudToast } from "./CinemaHudToast";
import { DebugDiagnosticsModal } from "./DebugDiagnosticsModal";
import { AudioStemMatrix } from "@/lib/audio-matrix";
import { useCinemaKeyboard } from "@/hooks/useCinemaKeyboard";
import { useCinemaViewport } from "@/hooks/useCinemaViewport";
import {
  formatResumeLabel,
  readDebugModalFromUrl,
  writeDebugModalToUrl,
} from "@/lib/cinema-persistence";
import { AmbientPoint, CaptionLine, MediaMetadata, SceneCue } from "@/types/cinema";
import { DialoguePresetId } from "@/types/audio-presets";
import { Play } from "lucide-react";
import { cn } from "@/lib/utils";
import Hls from "hls.js";

interface CinemaPlayerProps {
  media?: MediaMetadata | null;
}

export const CinemaPlayer: React.FC<CinemaPlayerProps> = ({ media }) => {
  // If no media is loaded, render clean cinema standby without firing network requests
  if (!media || !media.master_url) {
    return <CinemaStandby />;
  }

  return <CinemaPlayerInner media={media} />;
};

const CinemaPlayerInner: React.FC<{ media: MediaMetadata }> = ({ media }) => {
  const masterUrl = media.master_url;
  const ambientUrl = media.ambient_url || "";
  const captionsUrl = media.captions_url || "";
  const scenesUrl = media.scenes_url || "";
  const dialogueUrl = media.dialogue_url || "";
  const atmosphereUrl = media.atmosphere_url || "";
  const thumbnailsVttUrl = media.thumbnails_vtt || "";

  const {
    videoRef,
    hlsRef,
    isPlaying,
    isBuffering,
    currentTime,
    duration,
    bufferedEnd,
    isReady,
    videoDimensions,
    qualityLevels,
    selectedLevelIndex,
    currentPlayingLevelIndex,
    isAutoLevel,
    currentBitrate,
    resumeTime,
    clearResumeNotice,
    togglePlay,
    seek,
    setQualityLevel,
  } = useHlsPlayer({ src: masterUrl, autoPlay: false, mediaId: media.id });

  // 2.39:1 Anamorphic Scope Zoom & Viewport Geometry hook
  const {
    aspectMode: fitMode,
    setAspectMode: setFitMode,
    toggleAspectMode: toggleFitMode,
    metrics: viewportMetrics,
  } = useCinemaViewport(videoRef);

  // Audio stem elements & Web Audio API stem matrix
  const dialogueAudioRef = useRef<HTMLAudioElement | null>(null);
  const atmosphereAudioRef = useRef<HTMLAudioElement | null>(null);
  const audioMatrixRef = useRef<AudioStemMatrix | null>(null);
  const diaHlsRef = useRef<Hls | null>(null);
  const atmHlsRef = useRef<Hls | null>(null);

  // Data states
  const [ambientPoints, setAmbientPoints] = useState<AmbientPoint[]>([]);
  const [captions, setCaptions] = useState<CaptionLine[]>([]);
  const [scenes, setScenes] = useState<SceneCue[]>([]);

  // Player controls state
  const [dialoguePreset, setDialoguePreset] = useState<DialoguePresetId>("off");
  const [volume, setVolume] = useState(1.0);
  const [isMuted, setIsMuted] = useState(false);
  const [showCaptions, setShowCaptions] = useState(true);
  const [showAmbient, setShowAmbient] = useState(true);
  const [showControls, setShowControls] = useState(true);
  // Debug modal persists across refresh via `?debug=1` URL trick.
  const [isDebugOpen, setIsDebugOpen] = useState<boolean>(() => readDebugModalFromUrl());
  const [subtitleOffsetMs, setSubtitleOffsetMs] = useState(0);

  // Mirror modal state into the URL (replaceState: no navigation/history spam).
  useEffect(() => {
    writeDebugModalToUrl(isDebugOpen);
  }, [isDebugOpen]);

  // Keep modal in sync with back/forward navigation.
  useEffect(() => {
    const handlePopState = () => {
      setIsDebugOpen(readDebugModalFromUrl());
    };
    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, []);

  // Inactivity timer for controls auto-hide (3s)
  const inactivityTimerRef = useRef<NodeJS.Timeout | null>(null);

  const resetInactivityTimer = useCallback(() => {
    setShowControls(true);
    if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
    if (isPlaying) {
      inactivityTimerRef.current = setTimeout(() => {
        setShowControls(false);
      }, 3000);
    }
  }, [isPlaying]);

  useEffect(() => {
    if (!isPlaying) {
      setShowControls(true);
      if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
    } else {
      resetInactivityTimer();
    }
    return () => {
      if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
    };
  }, [isPlaying, resetInactivityTimer]);

  // Fullscreen helper
  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }, []);

  // Quality cycling handler for hotkey (Q)
  const handleCycleQuality = useCallback(() => {
    if (!qualityLevels || qualityLevels.length === 0) return;
    const manualOptions = qualityLevels.filter((q) => !q.isAuto);
    if (manualOptions.length === 0) return;

    if (selectedLevelIndex === -1) {
      // From Auto -> highest resolution manual level
      const target = manualOptions[0];
      setQualityLevel(target.levelIndex);
      triggerOSD("Quality", `${target.label} (${target.badge || "Locked"})`, 1200);
    } else {
      const pos = manualOptions.findIndex((o) => o.levelIndex === selectedLevelIndex);
      if (pos === -1 || pos === manualOptions.length - 1) {
        // Cycle back to Auto
        setQualityLevel(-1);
        triggerOSD("Quality", "Auto (Dynamic ABR)", 1200);
      } else {
        const nextOpt = manualOptions[pos + 1];
        setQualityLevel(nextOpt.levelIndex);
        triggerOSD("Quality", `${nextOpt.label} (${nextOpt.badge || "Locked"})`, 1200);
      }
    }
  }, [qualityLevels, selectedLevelIndex, setQualityLevel]);

  // High-Precision Video Frame Clock (rVFC / RAF) for zero-latency subtitles and ambient light
  const [highPrecisionTime, setHighPrecisionTime] = useState(0);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    let callbackId: number | null = null;
    let rafId: number | null = null;
    let lastReportedTime = -1;

    const vEl = video;
    const hasVFC = typeof (vEl as any).requestVideoFrameCallback === "function";

    const tick = (mediaTime?: number) => {
      const vTime = mediaTime !== undefined ? mediaTime : vEl.currentTime;
      if (Math.abs(vTime - lastReportedTime) >= 0.025) {
        lastReportedTime = vTime;
        setHighPrecisionTime(vTime);
      }

      if (hasVFC) {
        callbackId = (vEl as any).requestVideoFrameCallback((_: any, meta: any) =>
          tick(meta?.mediaTime)
        );
      } else {
        rafId = requestAnimationFrame(() => tick(vEl.currentTime));
      }
    };

    if (isPlaying) {
      if (hasVFC) {
        callbackId = (vEl as any).requestVideoFrameCallback((_: any, meta: any) =>
          tick(meta?.mediaTime)
        );
      } else {
        rafId = requestAnimationFrame(() => tick(vEl.currentTime));
      }
    } else {
      setHighPrecisionTime(vEl.currentTime);
    }

    return () => {
      if (callbackId !== null && hasVFC) {
        (vEl as any).cancelVideoFrameCallback(callbackId);
      }
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
    };
  }, [isPlaying, videoRef]);

  // Atomic 4-Phase Pause/Resume Barrier
  const atomicTogglePlay = useCallback(async () => {
    const video = videoRef.current;
    const dAudio = dialogueAudioRef.current;
    const aAudio = atmosphereAudioRef.current;
    const matrix = audioMatrixRef.current;
    if (!video) return;

    if (!video.paused) {
      const pauseTime = video.currentTime;
      video.pause();
      if (dAudio) dAudio.pause();
      if (aAudio) aAudio.pause();
      if (matrix) matrix.markPaused(pauseTime);
    } else {
      const startTime = video.currentTime;
      if (dAudio) dAudio.currentTime = startTime;
      if (aAudio) aAudio.currentTime = startTime;
      if (matrix) {
        await matrix.resume();
        matrix.prepareForPlay(startTime, 1500);
      }
      const playPromises: Promise<any>[] = [
        video.play().catch(() => {}),
      ];
      if (dAudio) playPromises.push(dAudio.play().catch(() => {}));
      if (aAudio) playPromises.push(aAudio.play().catch(() => {}));
      await Promise.allSettled(playPromises);
    }
  }, [videoRef]);

  const atomicSeek = useCallback((timeSec: number) => {
    const video = videoRef.current;
    const dAudio = dialogueAudioRef.current;
    const aAudio = atmosphereAudioRef.current;
    const matrix = audioMatrixRef.current;
    if (!video) return;

    const target = Math.max(0, Math.min(video.duration || Infinity, timeSec));
    video.currentTime = target;
    if (dAudio) dAudio.currentTime = target;
    if (aAudio) aAudio.currentTime = target;
    if (matrix) matrix.prepareForPlay(target, 1500);
    setHighPrecisionTime(target);
  }, [videoRef]);

  // Keyboard navigation & OSD toast controller
  const { osd, triggerOSD } = useCinemaKeyboard({
    videoRef,
    isPlaying,
    volume,
    isMuted,
    duration,
    showCaptions,
    fitMode,
    togglePlay: atomicTogglePlay,
    seek: atomicSeek,
    setVolume,
    setIsMuted,
    setShowCaptions,
    setFitMode,
    toggleFullscreen,
    onCycleQuality: handleCycleQuality,
    onToggleDebugModal: () => setIsDebugOpen((prev) => !prev),
    onCloseDebugModal: () => setIsDebugOpen(false),
    isDebugModalOpen: isDebugOpen,
    onNudgeSubtitleOffset: (deltaMs: number) => {
      setSubtitleOffsetMs((prev) => {
        const next = Math.max(-5000, Math.min(5000, prev + deltaMs));
        triggerOSD("Subtitle Sync", `${next >= 0 ? "+" : ""}${next}ms`, 1200);
        return next;
      });
    },
  });

  // Resume UX: toast the restored point and re-align dual audio stems.
  // The video clock itself is restored inside useHlsPlayer; stems load
  // separately so they must be explicitly seeked to the same timestamp.
  const resumeToastShownRef = useRef<number | null>(null);
  useEffect(() => {
    if (resumeTime == null || !isReady) return;
    if (resumeToastShownRef.current === resumeTime) return;
    resumeToastShownRef.current = resumeTime;

    const video = videoRef.current;
    const target = video && Number.isFinite(video.currentTime) ? video.currentTime : resumeTime;

    const syncStemsToTarget = () => {
      const dAudio = dialogueAudioRef.current;
      const aAudio = atmosphereAudioRef.current;
      if (dAudio) {
        try {
          if (Math.abs(dAudio.currentTime - target) > 0.3) dAudio.currentTime = target;
        } catch {
          // Stem media not seekable yet; canplay handler below retries.
        }
      }
      if (aAudio) {
        try {
          if (Math.abs(aAudio.currentTime - target) > 0.3) aAudio.currentTime = target;
        } catch {
          // Retry on canplay.
        }
      }
      if (audioMatrixRef.current) {
        audioMatrixRef.current.prepareForPlay(target, 1500);
      }
    };

    syncStemsToTarget();

    const dAudio = dialogueAudioRef.current;
    const aAudio = atmosphereAudioRef.current;
    dAudio?.addEventListener("canplay", syncStemsToTarget);
    aAudio?.addEventListener("canplay", syncStemsToTarget);

    triggerOSD("Resumed", `From ${formatResumeLabel(target)}`, 2500);

    const dismissTimer = setTimeout(() => {
      clearResumeNotice();
    }, 3000);

    return () => {
      dAudio?.removeEventListener("canplay", syncStemsToTarget);
      aAudio?.removeEventListener("canplay", syncStemsToTarget);
      clearTimeout(dismissTimer);
    };
  }, [resumeTime, isReady, videoRef, triggerOSD, clearResumeNotice]);

  // Direct Quality Selector change handler
  const handleQualityChange = useCallback((levelIndex: number) => {
    setQualityLevel(levelIndex);
    if (levelIndex === -1) {
      triggerOSD("Quality", "Auto (Dynamic ABR)", 1200);
    } else {
      const matched = qualityLevels.find((q) => q.levelIndex === levelIndex);
      const label = matched ? `${matched.label} (${matched.badge || "Locked"})` : "Manual Quality";
      triggerOSD("Quality", label, 1200);
    }
  }, [setQualityLevel, qualityLevels, triggerOSD]);

  // Dual audio stem stall & buffer synchronization protection
  useEffect(() => {
    const dAudio = dialogueAudioRef.current;
    const aAudio = atmosphereAudioRef.current;
    if (!dAudio || !aAudio) return;

    if (isBuffering || !isPlaying) {
      dAudio.pause();
      aAudio.pause();
    } else if (isPlaying) {
      dAudio.play().catch(() => {});
      aAudio.play().catch(() => {});
    }
  }, [isBuffering, isPlaying]);

  // Fetch metadata JSON assets safely
  useEffect(() => {
    if (ambientUrl) {
      fetch(ambientUrl)
        .then((res) => (res.ok ? res.json() : []))
        .then((data) => setAmbientPoints(data))
        .catch(() => {});
    } else {
      setAmbientPoints([]);
    }

    if (captionsUrl) {
      fetch(captionsUrl)
        .then((res) => (res.ok ? res.json() : []))
        .then((data) => setCaptions(data))
        .catch(() => {});
    } else {
      setCaptions([]);
    }

    if (scenesUrl) {
      fetch(scenesUrl)
        .then((res) => (res.ok ? res.json() : []))
        .then((data) => setScenes(data))
        .catch(() => {});
    } else {
      setScenes([]);
    }
  }, [ambientUrl, captionsUrl, scenesUrl]);

  // Attach Hls.js or native HLS to Audio Stem Elements
  useEffect(() => {
    const diaEl = dialogueAudioRef.current;
    const atmEl = atmosphereAudioRef.current;
    if (!diaEl || !atmEl) return;

    if (dialogueUrl.endsWith(".m3u8")) {
      if (Hls.isSupported()) {
        if (diaHlsRef.current) diaHlsRef.current.destroy();
        const diaHls = new Hls({
          maxBufferLength: 30,
          maxMaxBufferLength: 60,
          enableWorker: true,
          lowLatencyMode: false,
        });
        diaHls.loadSource(dialogueUrl);
        diaHls.attachMedia(diaEl);
        diaHlsRef.current = diaHls;
      } else {
        diaEl.src = dialogueUrl;
      }
    } else if (dialogueUrl) {
      diaEl.src = dialogueUrl;
    }

    if (atmosphereUrl.endsWith(".m3u8")) {
      if (atmHlsRef.current) atmHlsRef.current.destroy();
      const atmHls = new Hls({
        maxBufferLength: 30,
        maxMaxBufferLength: 60,
        enableWorker: true,
        lowLatencyMode: false,
      });
      atmHls.loadSource(atmosphereUrl);
      atmHls.attachMedia(atmEl);
      atmHlsRef.current = atmHls;
    } else if (atmosphereUrl) {
      atmEl.src = atmosphereUrl;
    }

    return () => {
      if (diaHlsRef.current) {
        diaHlsRef.current.destroy();
        diaHlsRef.current = null;
      }
      if (atmHlsRef.current) {
        atmHlsRef.current.destroy();
        atmHlsRef.current = null;
      }
    };
  }, [dialogueUrl, atmosphereUrl]);

  // Initialize Web Audio API Dual-Stem Matrix
  useEffect(() => {
    const video = videoRef.current;
    const dAudio = dialogueAudioRef.current;
    const aAudio = atmosphereAudioRef.current;

    if (!video || !dAudio || !aAudio) return;

    const matrix = new AudioStemMatrix();
    audioMatrixRef.current = matrix;

    const handlePlay = async () => {
      await matrix.resume();
      matrix.initialize(video, dAudio, aAudio);
      matrix.setPreset(dialoguePreset);
      matrix.setMasterVolume(isMuted ? 0 : volume);
      matrix.prepareForPlay(video.currentTime, 1500);
      dAudio.play().catch(() => {});
      aAudio.play().catch(() => {});
    };

    const handlePause = () => {
      matrix.markPaused(video.currentTime);
      dAudio.pause();
      aAudio.pause();
    };

    const handleSeeking = () => {
      matrix.prepareForPlay(video.currentTime, 1500);
      dAudio.currentTime = video.currentTime;
      aAudio.currentTime = video.currentTime;
    };

    video.addEventListener("play", handlePlay);
    video.addEventListener("pause", handlePause);
    video.addEventListener("seeking", handleSeeking);

    return () => {
      video.removeEventListener("play", handlePlay);
      video.removeEventListener("pause", handlePause);
      video.removeEventListener("seeking", handleSeeking);
      matrix.destroy();
    };
  }, [videoRef]);

  // Synchronize dialogue preset transitions
  useEffect(() => {
    if (audioMatrixRef.current) {
      audioMatrixRef.current.setPreset(dialoguePreset);
    }
  }, [dialoguePreset]);

  // Synchronize master volume
  useEffect(() => {
    if (audioMatrixRef.current) {
      audioMatrixRef.current.setMasterVolume(isMuted ? 0 : volume);
    }
    if (videoRef.current) {
      videoRef.current.volume = isMuted ? 0 : volume;
    }
  }, [volume, isMuted, videoRef]);

  return (
    <div
      onMouseMove={resetInactivityTimer}
      onClick={resetInactivityTimer}
      className={cn(
        "relative h-dvh w-full bg-[#08080A] text-white flex flex-col items-center justify-center overflow-hidden select-none",
        !showControls && isPlaying ? "cursor-none" : "cursor-default"
      )}
    >
      {/* 1. Ambient Bloom Light Canvas */}
      {showAmbient && (
        <AmbientBloomRenderer ambientPoints={ambientPoints} currentTime={highPrecisionTime} />
      )}

      {/* 2. Top Cinema Title Scrim Header (Zero admin button) */}
      <CinemaHeader
        title={media.title}
        year={media.year}
        visible={showControls || !isPlaying}
      />

      {/* 3. Cinema Master Viewport Canvas */}
      <div className="relative w-full h-full flex items-center justify-center overflow-hidden bg-black">
        <video
          ref={videoRef}
          playsInline
          muted={Boolean(dialogueUrl)}
          style={viewportMetrics.transformStyle}
          className="w-full h-full object-contain pointer-events-auto"
          onClick={atomicTogglePlay}
        />

        {/* Stem Audio Elements */}
        {dialogueUrl && (
          <audio
            ref={dialogueAudioRef}
            preload="auto"
            crossOrigin="anonymous"
          />
        )}
        {atmosphereUrl && (
          <audio
            ref={atmosphereAudioRef}
            preload="auto"
            crossOrigin="anonymous"
          />
        )}

        {/* Play Overlay Indicator When Paused */}
        {!isPlaying && isReady && (
          <div
            onClick={atomicTogglePlay}
            className="absolute inset-0 flex items-center justify-center bg-black/25 backdrop-blur-[1px] cursor-pointer transition-opacity duration-200 hover:bg-black/15 z-10"
          >
            <div className="h-20 w-20 rounded-full bg-zinc-950/80 border border-zinc-700/60 backdrop-blur-md flex items-center justify-center text-white shadow-2xl transition-transform hover:scale-105 active:scale-95">
              <Play className="h-8 w-8 fill-white ml-1" />
            </div>
          </div>
        )}

        {/* 4. Subtitle Typography Engine (Elevated inside canvas) */}
        {showCaptions && (
          <KineticCaptionEngine
            captions={captions}
            currentTime={highPrecisionTime}
            onSeek={atomicSeek}
            showControls={showControls || !isPlaying}
            offsetMs={subtitleOffsetMs}
          />
        )}

        {/* 5. In-Canvas Player OSD Dock */}
        <PlayerOSD
          isPlaying={isPlaying}
          currentTime={currentTime}
          duration={duration}
          bufferedEnd={bufferedEnd}
          scenes={scenes}
          thumbnailsVttUrl={thumbnailsVttUrl}
          onTogglePlay={atomicTogglePlay}
          onSeek={atomicSeek}
          volume={volume}
          isMuted={isMuted}
          onVolumeChange={(v) => {
            setVolume(v);
            setIsMuted(false);
          }}
          onToggleMute={() => setIsMuted(!isMuted)}
          dialoguePreset={dialoguePreset}
          onDialoguePresetChange={setDialoguePreset}
          qualityLevels={qualityLevels}
          selectedQualityIndex={selectedLevelIndex}
          currentPlayingQualityIndex={currentPlayingLevelIndex}
          isAutoQuality={isAutoLevel}
          currentBitrate={currentBitrate}
          activeDimensions={videoDimensions}
          onQualityChange={handleQualityChange}
          showCaptions={showCaptions}
          onToggleCaptions={() => setShowCaptions((c) => !c)}
          showAmbient={showAmbient}
          onToggleAmbient={() => setShowAmbient((a) => !a)}
          fitMode={fitMode}
          onToggleFitMode={toggleFitMode}
          showControls={showControls || !isPlaying}
          onUserInteraction={resetInactivityTimer}
        />
      </div>

      {/* 6. Technical Cinema Diagnostics HUD (Activated by '.') */}
      <DebugDiagnosticsModal
        isOpen={isDebugOpen}
        onClose={() => setIsDebugOpen(false)}
        media={media}
        videoRef={videoRef}
        hlsRef={hlsRef}
        dialogueAudioRef={dialogueAudioRef}
        atmosphereAudioRef={atmosphereAudioRef}
        audioMatrixRef={audioMatrixRef}
        dialoguePreset={dialoguePreset}
        ambientPoints={ambientPoints}
        captions={captions}
        qualityLevels={qualityLevels}
        selectedQualityIndex={selectedLevelIndex}
        currentPlayingQualityIndex={currentPlayingLevelIndex}
        isAutoQuality={isAutoLevel}
        currentBitrate={currentBitrate}
        videoDimensions={videoDimensions}
        fitMode={fitMode}
      />

      {/* 7. Keyboard Shortcut & Stream Quality HUD Toast (1.2s non-intrusive) */}
      <CinemaHudToast toast={osd} />
    </div>
  );
};
