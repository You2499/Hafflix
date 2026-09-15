"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export interface SliderCue {
  timestamp: number;
  label?: string;
}

export interface SliderProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "onChange"> {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  bufferValue?: number;
  cues?: SliderCue[];
  onValueChange?: (value: number) => void;
  onValueCommit?: (value: number) => void;
  onHoverChange?: (hoverValue: number | null, clientX: number) => void;
  disabled?: boolean;
}

export const Slider = React.forwardRef<HTMLDivElement, SliderProps>(
  (
    {
      className,
      value,
      min = 0,
      max = 100,
      step = 0.1,
      bufferValue = 0,
      cues = [],
      onValueChange,
      onValueCommit,
      onHoverChange,
      disabled = false,
      ...props
    },
    ref
  ) => {
    const trackRef = React.useRef<HTMLDivElement | null>(null);
    const [isDragging, setIsDragging] = React.useState(false);
    const [hoverRatio, setHoverRatio] = React.useState<number | null>(null);

    const range = Math.max(0.0001, max - min);
    const clampedValue = Math.min(max, Math.max(min, value));
    const activePercent = ((clampedValue - min) / range) * 100;
    const bufferPercent = Math.min(100, Math.max(0, ((bufferValue - min) / range) * 100));

    const calculateValueFromPointer = React.useCallback(
      (clientX: number) => {
        if (!trackRef.current) return clampedValue;
        const rect = trackRef.current.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        let rawVal = min + ratio * range;

        // 10px magnetic snapping
        const snapPxThreshold = 10;
        for (const cue of cues) {
          const cueRatio = (cue.timestamp - min) / range;
          const cuePx = cueRatio * rect.width;
          const pointerPx = ratio * rect.width;
          if (Math.abs(pointerPx - cuePx) <= snapPxThreshold) {
            rawVal = cue.timestamp;
            break;
          }
        }

        if (step > 0) {
          const stepped = Math.round((rawVal - min) / step) * step + min;
          return Math.min(max, Math.max(min, stepped));
        }
        return Math.min(max, Math.max(min, rawVal));
      },
      [min, max, range, step, cues, clampedValue]
    );

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (disabled) return;
      e.preventDefault();
      trackRef.current?.setPointerCapture(e.pointerId);
      setIsDragging(true);

      const newVal = calculateValueFromPointer(e.clientX);
      onValueChange?.(newVal);
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!trackRef.current) return;
      const rect = trackRef.current.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      setHoverRatio(ratio);

      const hoverVal = min + ratio * range;
      onHoverChange?.(hoverVal, e.clientX);

      if (isDragging && !disabled) {
        const newVal = calculateValueFromPointer(e.clientX);
        onValueChange?.(newVal);
      }
    };

    const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
      if (isDragging) {
        try {
          trackRef.current?.releasePointerCapture(e.pointerId);
        } catch {}
        setIsDragging(false);
        const finalVal = calculateValueFromPointer(e.clientX);
        onValueCommit?.(finalVal);
      }
    };

    const handlePointerLeave = () => {
      setHoverRatio(null);
      onHoverChange?.(null, 0);
    };

    return (
      <div
        ref={ref}
        role="slider"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={clampedValue}
        aria-disabled={disabled}
        tabIndex={disabled ? -1 : 0}
        className={cn(
          "group relative flex items-center select-none touch-none cursor-pointer py-2",
          disabled && "opacity-40 cursor-not-allowed pointer-events-none",
          className
        )}
        {...props}
      >
        <div
          ref={trackRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onPointerLeave={handlePointerLeave}
          className="relative h-1.5 w-full rounded-full bg-zinc-800/90 transition-[height] group-hover:h-2 group-focus-within:h-2"
        >
          {bufferPercent > 0 && (
            <div
              className="absolute left-0 top-0 h-full rounded-full bg-zinc-700/50 pointer-events-none"
              style={{ width: `${bufferPercent}%` }}
            />
          )}

          {hoverRatio !== null && (
            <div
              className="absolute left-0 top-0 h-full rounded-full bg-zinc-700/30 pointer-events-none"
              style={{ width: `${hoverRatio * 100}%` }}
            />
          )}

          <div
            className="absolute left-0 top-0 h-full rounded-full bg-zinc-100 pointer-events-none transition-none"
            style={{ width: `${activePercent}%` }}
          />

          {cues.map((cue, idx) => {
            const cuePct = ((cue.timestamp - min) / range) * 100;
            return (
              <div
                key={idx}
                className="absolute top-0 h-full w-[2px] -translate-x-1/2 bg-zinc-950 pointer-events-none"
                style={{ left: `${cuePct}%` }}
              />
            );
          })}

          <div
            className={cn(
              "absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-3.5 w-3.5 rounded-full bg-white shadow-md border border-zinc-300 pointer-events-none transition-transform duration-100",
              isDragging ? "scale-110" : "scale-0 group-hover:scale-100 group-focus-within:scale-100"
            )}
            style={{ left: `${activePercent}%` }}
          />
        </div>
      </div>
    );
  }
);
Slider.displayName = "Slider";
