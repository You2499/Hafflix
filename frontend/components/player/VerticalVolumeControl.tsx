"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Volume2, VolumeX } from "lucide-react";

interface VerticalVolumeControlProps {
  video: HTMLVideoElement | null;
  volume: number;
  isMuted: boolean;
}

export function VerticalVolumeControl({
  video,
  volume,
  isMuted,
}: VerticalVolumeControlProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const lastNonZeroVolumeRef = useRef<number>(volume > 0 ? volume : 1.0);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  if (volume > 0 && !isMuted) {
    lastNonZeroVolumeRef.current = volume;
  }

  const effectiveVolume = isMuted ? 0 : volume;

  const setEffectiveVolume = useCallback(
    (newVal: number) => {
      if (!video) return;
      const clamped = Math.max(0, Math.min(1, newVal));
      video.volume = clamped;
      video.muted = clamped === 0;
      if (clamped > 0) {
        lastNonZeroVolumeRef.current = clamped;
      }
    },
    [video],
  );

  const toggleMute = useCallback(() => {
    if (!video) return;
    if (isMuted || volume === 0) {
      const restore = lastNonZeroVolumeRef.current > 0 ? lastNonZeroVolumeRef.current : 1.0;
      video.muted = false;
      video.volume = restore;
    } else {
      video.muted = true;
    }
  }, [video, isMuted, volume]);

  const commitFromClientY = useCallback(
    (clientY: number) => {
      const rect = trackRef.current?.getBoundingClientRect();
      if (!rect || rect.height <= 0) return;
      const fraction = Math.max(0, Math.min(1, (rect.bottom - clientY) / rect.height));
      setEffectiveVolume(fraction);
    },
    [setEffectiveVolume],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    setIsDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    commitFromClientY(e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isDragging) {
      commitFromClientY(e.clientY);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    setIsDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.stopPropagation();
    const delta = e.deltaY < 0 ? 0.05 : -0.05;
    setEffectiveVolume(effectiveVolume + delta);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setEffectiveVolume(effectiveVolume + 0.05);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setEffectiveVolume(effectiveVolume - 0.05);
    } else if (e.key === "m" || e.key === "M") {
      e.preventDefault();
      toggleMute();
    }
  };

  const handleMouseEnter = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setIsOpen(true);
  };

  const handleMouseLeave = () => {
    if (isDragging) return;
    closeTimerRef.current = setTimeout(() => {
      setIsOpen(false);
      closeTimerRef.current = null;
    }, 150);
  };

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  const percentage = Math.round(effectiveVolume * 100);

  return (
    <div
      className="relative flex items-center"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onWheel={handleWheel}
    >
      {/* Vertical Slider Popover */}
      <div
        className={`absolute bottom-full left-1/2 z-50 mb-3 -translate-x-1/2 flex flex-col items-center rounded-[16px] border border-[#333333] bg-[#242424] p-3 shadow-xl shadow-black/60 transform-gpu transition-all duration-150 ease-out ${
          isOpen || isDragging
            ? "opacity-100 scale-100 pointer-events-auto"
            : "opacity-0 scale-95 pointer-events-none"
        }`}
      >
        {/* Percentage label */}
        <span className="tnum mb-2.5 font-sans text-[10px] font-semibold text-white/90 select-none">
          {percentage}%
        </span>

        {/* Custom Vertical Slider Track */}
        <div
          ref={trackRef}
          role="slider"
          aria-label="Volume"
          aria-orientation="vertical"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percentage}
          tabIndex={0}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onKeyDown={handleKeyDown}
          className="relative h-28 w-6 flex items-center justify-center cursor-pointer select-none touch-none focus:outline-none"
        >
          {/* Groove */}
          <div className="relative h-full w-1.5 overflow-hidden rounded-full bg-white/20">
            {/* Filled bar */}
            <div
              className="absolute inset-x-0 bottom-0 rounded-full bg-white transition-[height] duration-75 ease-out"
              style={{ height: `${percentage}%` }}
            />
          </div>

          {/* Thumb Pill */}
          <div
            className="pointer-events-none absolute left-1/2 h-3.5 w-3.5 -translate-x-1/2 rounded-full bg-white shadow-md transition-[bottom] duration-75 ease-out"
            style={{
              bottom: `calc(${percentage}% - 7px)`,
            }}
          />
        </div>
      </div>

      {/* Volume / Mute Button */}
      <button
        type="button"
        onClick={toggleMute}
        className="sr-focusable rounded-full p-2 text-white/75 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white"
        title={isMuted || volume === 0 ? "Unmute (M)" : "Mute (M)"}
        aria-label={isMuted || volume === 0 ? "Unmute" : "Mute"}
      >
        {isMuted || volume === 0 ? (
          <VolumeX className="h-4.5 w-4.5" />
        ) : (
          <Volume2 className="h-4.5 w-4.5" />
        )}
      </button>
    </div>
  );
}
