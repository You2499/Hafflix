"use client";

import React, { useMemo } from "react";
import { ArrowRight } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";

export interface StingerSpan {
  start: number;
  end?: number;
}

export interface StingerCountdownInfo {
  number: number;
  totalStingers: number;
  remainingSeconds: number;
  progress: number;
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

/**
 * Formats verbage matching Hafflix specs:
 * 1st stinger: "There is a post credit scene in xs or xmin : xxs"
 * Subsequent: "There is another post credit scene in xs or xmin : xxs"
 */
export function formatStingerCountdownText(
  remainingSeconds: number,
  stingerNumber: number = 1,
): string {
  const prefix =
    stingerNumber > 1
      ? "There is another post credit scene in "
      : "There is a post credit scene in ";

  const s = Math.max(0, Math.floor(remainingSeconds));
  const m = Math.floor(s / 60);
  const sec = s % 60;

  const timeStr =
    m > 0
      ? `${m}min : ${String(sec).padStart(2, "0")}s`
      : `${sec}s`;

  return `${prefix}${timeStr}`;
}

export interface AnimatedDigitProps {
  char: string;
  order?: number;
  /** Overrides the default white glyph (e.g. emerald stat text). */
  className?: string;
}

export function AnimatedDigit({ char, order = 0, className }: AnimatedDigitProps) {
  return (
    <span
      style={{ perspective: 300 }}
      className="relative inline-flex h-[1.3em] min-w-[0.62em] items-center justify-center overflow-hidden align-middle"
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={char}
          initial={{ y: "100%", opacity: 0, rotateX: -35 }}
          animate={{ y: "0%", opacity: 1, rotateX: 0 }}
          exit={{ y: "-100%", opacity: 0, rotateX: 35 }}
          transition={{
            duration: 0.28,
            delay: order * 0.04,
            ease: [0.22, 1, 0.36, 1],
          }}
          className={`inline-block font-mono font-semibold tnum ${className ?? "text-white"}`}
        >
          {char}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

export function AnimatedCountdown({ remainingSeconds }: { remainingSeconds: number }) {
  const s = Math.max(0, Math.floor(remainingSeconds));
  const m = Math.floor(s / 60);
  const sec = s % 60;

  const minStr = m > 0 ? String(m) : null;
  const secStr = m > 0 ? String(sec).padStart(2, "0") : String(sec);

  const totalDigits = (minStr ? minStr.length : 0) + secStr.length;

  return (
    <span className="inline-flex items-center font-sans tracking-normal tnum">
      {minStr !== null && (
        <>
          {minStr.split("").map((digit, i) => {
            const order = totalDigits - 1 - i;
            return <AnimatedDigit key={`min-${i}`} char={digit} order={order} />;
          })}
          <span className="px-0.5 text-white/90">min : </span>
        </>
      )}

      {secStr.split("").map((digit, i) => {
        const digitIndex = (minStr ? minStr.length : 0) + i;
        const order = totalDigits - 1 - digitIndex;
        return <AnimatedDigit key={`sec-${i}`} char={digit} order={order} />;
      })}
      <span className="text-white/90">s</span>
    </span>
  );
}

export interface PostCreditStingerPillProps {
  currentTime: number;
  creditsStart?: number | null;
  postCreditStingers?: StingerSpan[] | null;
  /** Whether player controls (seek bar, fullscreen) are currently visible */
  isControlsVisible?: boolean;
  /** Optional click handler to seek directly to the stinger scene */
  onJump?: (targetSeconds: number) => void;
}

export function PostCreditStingerPill({
  currentTime,
  creditsStart,
  postCreditStingers,
  isControlsVisible = true,
  onJump,
}: PostCreditStingerPillProps) {
  const countdown = useMemo(
    () => getActiveStingerCountdown(currentTime, creditsStart, postCreditStingers),
    [currentTime, creditsStart, postCreditStingers],
  );

  if (!countdown) return null;

  const { number, remainingSeconds, progress, stinger } = countdown;
  const widthPercent = Math.max(0, Math.min(100, progress * 100));
  const prefix =
    number > 1
      ? "There is another post credit scene in "
      : "There is a post credit scene in ";
  const fullAriaLabel = formatStingerCountdownText(remainingSeconds, number);

  return (
    <div
      aria-live="polite"
      role="status"
      className={`pointer-events-none absolute right-6 z-30 transition-all duration-300 ease-out ${
        isControlsVisible ? "bottom-[108px]" : "bottom-7"
      }`}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onJump?.(stinger.start);
        }}
        aria-label={`${fullAriaLabel}. Jump to post credit scene.`}
        className="pointer-events-auto group relative inline-flex h-11 select-none items-center overflow-hidden rounded-[8px] border border-[#333333] bg-[#141414]/95 pl-4 pr-2 font-sans text-xs font-semibold text-white shadow-[0_8px_32px_rgba(0,0,0,0.75)] backdrop-blur-md transition-colors duration-150 ease-out hover:border-white/30 hover:bg-[#1A1A1A] cursor-pointer sm:text-[13px]"
      >
        {/* Draining progress bar fill (reducing as countdown elapses) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 bg-white/20 transition-all duration-200 ease-linear"
          style={{ width: `${widthPercent}%` }}
        />

        {/* Vertically centered content: prefix text + animated digits + arrow badge */}
        <div className="relative z-10 flex items-center gap-1.5 leading-none">
          <span className="text-white/95">{prefix}</span>

          <AnimatedCountdown remainingSeconds={remainingSeconds} />

          {/* Visual affordance badge with -> arrow (unclickable, whole pill is the button) */}
          <span
            aria-hidden="true"
            className="pointer-events-none ml-1.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] bg-[#E60023] text-white shadow-sm transition-all duration-150 group-hover:bg-[#CC001F] group-hover:scale-105"
          >
            <ArrowRight className="h-4 w-4 stroke-[2.5]" />
          </span>
        </div>
      </button>
    </div>
  );
}
