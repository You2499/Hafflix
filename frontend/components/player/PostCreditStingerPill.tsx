"use client";

import React, { useMemo } from "react";
import { Sparkles, Film } from "lucide-react";

export interface StingerSpan {
  start: number;
  end?: number;
}

export interface StingerCountdownInfo {
  number: number;
  totalStingers: number;
  remainingSeconds: number;
  progress: number; // 1.0 (at window start) -> 0.0 (when stinger hits)
  stinger: StingerSpan;
}

export function getActiveStingerCountdown(
  currentTime: number,
  creditsStart: number | null | undefined,
  stingers?: StingerSpan[] | null,
): StingerCountdownInfo | null {
  if (creditsStart == null || !Number.isFinite(creditsStart)) return null;
  if (currentTime < creditsStart) return null;
  if (!stingers || stingers.length === 0) return null;

  const validStingers = stingers
    .filter((s) => typeof s.start === "number" && Number.isFinite(s.start) && s.start >= 0)
    .sort((a, b) => a.start - b.start);

  if (validStingers.length === 0) return null;

  for (let i = 0; i < validStingers.length; i++) {
    const stinger = validStingers[i];
    const prevEnd = i === 0 ? creditsStart : (validStingers[i - 1].end ?? validStingers[i - 1].start);

    if (currentTime < stinger.start) {
      if (currentTime >= prevEnd) {
        const windowDuration = Math.max(1, stinger.start - prevEnd);
        const remaining = Math.max(0, stinger.start - currentTime);
        const progress = Math.max(0, Math.min(1, remaining / windowDuration));
        return {
          number: i + 1,
          totalStingers: validStingers.length,
          remainingSeconds: Math.ceil(remaining),
          progress,
          stinger,
        };
      }
    } else {
      // Current playhead has reached or passed this stinger's start.
      // If the scene has a known end and is currently playing, hide the pill.
      const currentEnd = stinger.end ?? (stinger.start + 30);
      if (currentTime <= currentEnd) {
        return null;
      }
      // If past the end, loop continues to next stinger.
    }
  }

  return null;
}

function formatCountdownTime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(s / 60);
  const sec = s % 60;
  if (m > 0) {
    return `${m}:${String(sec).padStart(2, "0")}`;
  }
  return `${sec}s`;
}

interface PostCreditStingerPillProps {
  currentTime: number;
  creditsStart?: number | null;
  postCreditStingers?: StingerSpan[] | null;
  /** Whether player controls (seek bar, fullscreen) are currently visible */
  isControlsVisible?: boolean;
}

export function PostCreditStingerPill({
  currentTime,
  creditsStart,
  postCreditStingers,
  isControlsVisible = true,
}: PostCreditStingerPillProps) {
  const countdown = useMemo(
    () => getActiveStingerCountdown(currentTime, creditsStart, postCreditStingers),
    [currentTime, creditsStart, postCreditStingers],
  );

  if (!countdown) return null;

  const { number, remainingSeconds, progress } = countdown;
  const widthPercent = Math.max(0, Math.min(100, progress * 100));

  return (
    <div
      aria-live="polite"
      role="status"
      className={`pointer-events-none absolute right-6 z-30 transition-all duration-300 ease-out ${
        isControlsVisible ? "bottom-[108px]" : "bottom-7"
      }`}
    >
      <div className="relative flex select-none items-center overflow-hidden rounded-full border border-white/20 bg-[#121212]/92 px-4 py-2.5 shadow-[0_8px_32px_rgba(0,0,0,0.7)] backdrop-blur-md">
        {/* Draining background fill (Netflix style next/stinger indicator) */}
        <div
          aria-hidden="true"
          className="absolute inset-y-0 left-0 bg-white/15 transition-all duration-200 ease-linear"
          style={{ width: `${widthPercent}%` }}
        />

        {/* Bottom accent progress track */}
        <div aria-hidden="true" className="absolute bottom-0 left-0 right-0 h-[2.5px] bg-black/40">
          <div
            className="h-full bg-[#E50914] shadow-[0_0_8px_rgba(229,9,20,0.8)] transition-all duration-200 ease-linear"
            style={{ width: `${widthPercent}%` }}
          />
        </div>

        {/* Pill Content */}
        <div className="relative z-10 flex items-center gap-2.5">
          <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#E50914]/20 text-[#E50914]">
            <Sparkles className="h-3 w-3 fill-[#E50914]" />
          </div>

          <span className="font-sans text-[11px] font-bold uppercase tracking-wider text-white drop-shadow-sm sm:text-xs">
            THERE IS A POST CREDIT CUT SCENE {number}
          </span>

          <span className="tnum font-mono text-[11px] font-semibold text-white/75 drop-shadow-sm">
            {formatCountdownTime(remainingSeconds)}
          </span>
        </div>
      </div>
    </div>
  );
}
