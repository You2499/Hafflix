// frontend/hooks/useCinemaKeyboard.ts
"use client";

import { useEffect, useState, useRef, useCallback } from "react";

export interface OSDState {
  id: number;
  label: string;
  sublabel?: string;
}

interface UseCinemaKeyboardOptions {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  isPlaying: boolean;
  volume: number;
  isMuted: boolean;
  duration: number;
  showCaptions: boolean;
  fitMode: "native" | "scope";
  togglePlay: () => void;
  seek: (time: number) => void;
  setVolume: (v: number) => void;
  setIsMuted: (m: boolean) => void;
  setShowCaptions: (c: boolean | ((prev: boolean) => boolean)) => void;
  setFitMode: (f: "native" | "scope" | ((prev: "native" | "scope") => "native" | "scope")) => void;
  toggleFullscreen: () => void;
  onCycleQuality?: () => void;
  onToggleDebugModal?: () => void;
  onCloseDebugModal?: () => void;
  isDebugModalOpen?: boolean;
  onNudgeSubtitleOffset?: (deltaMs: number) => void;
}

export function useCinemaKeyboard({
  videoRef,
  isPlaying,
  volume,
  isMuted,
  duration,
  showCaptions,
  fitMode,
  togglePlay,
  seek,
  setVolume,
  setIsMuted,
  setShowCaptions,
  setFitMode,
  toggleFullscreen,
  onCycleQuality,
  onToggleDebugModal,
  onCloseDebugModal,
  isDebugModalOpen,
  onNudgeSubtitleOffset,
}: UseCinemaKeyboardOptions) {
  const [osd, setOsd] = useState<OSDState | null>(null);
  const osdTimerRef = useRef<NodeJS.Timeout | null>(null);

  const triggerOSD = useCallback((label: string, sublabel?: string, durationMs: number = 1200) => {
    if (osdTimerRef.current) clearTimeout(osdTimerRef.current);
    setOsd({ id: Date.now(), label, sublabel });
    osdTimerRef.current = setTimeout(() => {
      setOsd(null);
    }, durationMs);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Guard against inputs, textareas, etc.
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      // Allow Cmd+K or Ctrl+K to pass through
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        return;
      }

      const video = videoRef.current;
      const key = e.key;
      const lowerKey = key.toLowerCase();

      switch (lowerKey) {
        // Play / Pause (Space or K)
        case " ":
        case "k": {
          e.preventDefault();
          togglePlay();
          triggerOSD(isPlaying ? "Paused" : "Playing");
          break;
        }

        // Cycle Video Stream Quality (Q)
        case "q": {
          e.preventDefault();
          if (onCycleQuality) {
            onCycleQuality();
          }
          break;
        }

        // Seek backward 10s (J)
        case "j": {
          e.preventDefault();
          if (video) {
            const newT = Math.max(0, video.currentTime - 10);
            seek(newT);
            triggerOSD("-10s");
          }
          break;
        }

        // Seek forward 10s (L)
        case "l": {
          e.preventDefault();
          if (video) {
            const newT = Math.min(duration || Infinity, video.currentTime + 10);
            seek(newT);
            triggerOSD("+10s");
          }
          break;
        }

        // Fine Seek backward 5s (ArrowLeft)
        case "arrowleft": {
          e.preventDefault();
          if (video) {
            const newT = Math.max(0, video.currentTime - 5);
            seek(newT);
            triggerOSD("-5s");
          }
          break;
        }

        // Fine Seek forward 5s (ArrowRight)
        case "arrowright": {
          e.preventDefault();
          if (video) {
            const newT = Math.min(duration || Infinity, video.currentTime + 5);
            seek(newT);
            triggerOSD("+5s");
          }
          break;
        }

        // Volume Up 5% (ArrowUp)
        case "arrowup": {
          e.preventDefault();
          setIsMuted(false);
          const newVol = Math.min(1.0, Math.round((volume + 0.05) * 100) / 100);
          setVolume(newVol);
          triggerOSD(`Volume ${Math.round(newVol * 100)}%`);
          break;
        }

        // Volume Down 5% (ArrowDown)
        case "arrowdown": {
          e.preventDefault();
          const newVol = Math.max(0.0, Math.round((volume - 0.05) * 100) / 100);
          setVolume(newVol);
          if (newVol === 0) {
            setIsMuted(true);
            triggerOSD("Muted");
          } else {
            setIsMuted(false);
            triggerOSD(`Volume ${Math.round(newVol * 100)}%`);
          }
          break;
        }

        // Mute toggle (M)
        case "m": {
          e.preventDefault();
          const nextMute = !isMuted;
          setIsMuted(nextMute);
          triggerOSD(nextMute ? "Muted" : `Volume ${Math.round(volume * 100)}%`);
          break;
        }

        // Captions toggle (C)
        case "c": {
          e.preventDefault();
          setShowCaptions((prev) => {
            const next = !prev;
            triggerOSD(next ? "Captions On" : "Captions Off");
            return next;
          });
          break;
        }

        // Scope 2.39:1 Anamorphic Fill toggle (Z)
        case "z": {
          e.preventDefault();
          setFitMode((prev) => {
            const next = prev === "native" ? "scope" : "native";
            triggerOSD(next === "scope" ? "2.39:1 Scope" : "Smart Fit");
            return next;
          });
          break;
        }

        // Fullscreen toggle (F)
        case "f": {
          e.preventDefault();
          toggleFullscreen();
          break;
        }

        // Subtitle Sync Nudge: [ = -50ms, ] = +50ms
        case "[": {
          e.preventDefault();
          if (onNudgeSubtitleOffset) {
            onNudgeSubtitleOffset(-50);
          }
          break;
        }
        case "]": {
          e.preventDefault();
          if (onNudgeSubtitleOffset) {
            onNudgeSubtitleOffset(50);
          }
          break;
        }

        // Percentage Jump (0-9)
        case "0":
        case "1":
        case "2":
        case "3":
        case "4":
        case "5":
        case "6":
        case "7":
        case "8":
        case "9": {
          e.preventDefault();
          const pct = parseInt(lowerKey, 10) * 0.1;
          if (duration > 0) {
            seek(duration * pct);
            triggerOSD(`${Math.round(pct * 100)}%`);
          }
          break;
        }

        // Diagnostics HUD Toggle (.)
        case ".": {
          e.preventDefault();
          if (onToggleDebugModal) {
            onToggleDebugModal();
          }
          break;
        }

        // Escape to dismiss Debug Modal
        case "escape": {
          if (isDebugModalOpen && onCloseDebugModal) {
            e.preventDefault();
            onCloseDebugModal();
          }
          break;
        }

        default:
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      if (osdTimerRef.current) clearTimeout(osdTimerRef.current);
    };
  }, [
    videoRef,
    isPlaying,
    volume,
    isMuted,
    duration,
    showCaptions,
    fitMode,
    togglePlay,
    seek,
    setVolume,
    setIsMuted,
    setShowCaptions,
    setFitMode,
    toggleFullscreen,
    onCycleQuality,
    onToggleDebugModal,
    onCloseDebugModal,
    isDebugModalOpen,
    onNudgeSubtitleOffset,
    triggerOSD,
  ]);

  return { osd, triggerOSD };
}
