"use client";

import React, { useCallback, useRef } from "react";

interface SliderProps {
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  ariaLabel: string;
  disabled?: boolean;
  variant?: "default" | "overlay";
}

/** Custom range slider. Pointer drag + full keyboard support, no native input. */
export function Slider({
  value,
  min,
  max,
  step,
  onChange,
  ariaLabel,
  disabled = false,
  variant = "default",
}: SliderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragging = useRef(false);

  const clamp = (v: number) => Math.max(min, Math.min(max, v));
  const quantize = (v: number) => {
    const q = Math.round((v - min) / step) * step + min;
    return clamp(Number(q.toFixed(6)));
  };
  const fraction = max === min ? 0 : (clamp(value) - min) / (max - min);

  const commitFromClientX = useCallback(
    (clientX: number) => {
      const rect = trackRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      onChange(quantize(min + ((clientX - rect.left) / rect.width) * (max - min)));
    },
    [min, max, step, onChange]
  );

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    dragging.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore — mouse fallback still tracks via move/up
    }
    commitFromClientX(e.clientX);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragging.current && !disabled) commitFromClientX(e.clientX);
  };
  const endDrag = () => {
    dragging.current = false;
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const jump = (max - min) / 10;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      e.preventDefault();
      onChange(quantize(clamp(value) + step));
    } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      e.preventDefault();
      onChange(quantize(clamp(value) - step));
    } else if (e.key === "Home") {
      e.preventDefault();
      onChange(min);
    } else if (e.key === "End") {
      e.preventDefault();
      onChange(max);
    } else if (e.key === "PageUp") {
      e.preventDefault();
      onChange(quantize(clamp(value) + jump));
    } else if (e.key === "PageDown") {
      e.preventDefault();
      onChange(quantize(clamp(value) - jump));
    }
  };

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Number(clamp(value).toFixed(3))}
      aria-valuetext={`${Number(clamp(value).toFixed(3))}`}
      aria-disabled={disabled}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
      className={`sr-focusable relative flex h-6 w-full touch-none items-center ${
        disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer"
      }`}
    >
      <div
        className={`relative h-1.5 w-full overflow-hidden rounded-full ${
          variant === "overlay" ? "bg-white/20" : "bg-[#222222]"
        }`}
      >
        <div
          aria-hidden="true"
          className="absolute inset-y-0 left-0 w-full origin-left rounded-full bg-white"
          style={{ transform: `scaleX(${fraction})` }}
        />
      </div>
      <span
        aria-hidden="true"
        className="absolute h-3 w-3 rounded-full bg-white"
        style={{ left: `calc(${(fraction * 100).toFixed(2)}% - 6px)` }}
      />
    </div>
  );
}
