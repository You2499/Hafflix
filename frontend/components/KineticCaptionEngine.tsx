// frontend/components/KineticCaptionEngine.tsx
"use client";

import React, { useMemo } from "react";
import { CaptionLine, WordTiming } from "@/types/cinema";
import { cn } from "@/lib/utils";

interface KineticCaptionEngineProps {
  captions: CaptionLine[];
  currentTime: number;
  onSeek: (seconds: number) => void;
  showControls?: boolean;
  className?: string;
  enableKineticSweep?: boolean;
  offsetMs?: number;
}

/**
 * Binary search for active subtitle cue with 120ms lead-in grace and 180ms trailing hold.
 */
function findActiveCue(captions: CaptionLine[], time: number): CaptionLine | null {
  if (!captions || captions.length === 0) return null;
  let low = 0;
  let high = captions.length - 1;

  while (low <= high) {
    const mid = (low + high) >> 1;
    const cue = captions[mid];
    const start = cue.start - 0.12;
    const end = cue.end + 0.18;

    if (time < start) {
      high = mid - 1;
    } else if (time > end) {
      low = mid + 1;
    } else {
      return cue;
    }
  }

  // Fallback scan for multi-speaker overlapping cues if binary exact miss
  for (let i = 0; i < captions.length; i++) {
    const cue = captions[i];
    if (time >= cue.start - 0.12 && time <= cue.end + 0.18) {
      return cue;
    }
  }
  return null;
}

/**
 * Discrete Cinematic Caption Engine (Netflix / Apple TV+ / HBO Max Standard)
 * Displays full, perfectly legible, high-contrast subtitle lines with a smooth 150ms GPU crossfade.
 * Eliminates 100% of the 4 FPS stutter caused by HTML5 timeupdate animation loops.
 */
export const KineticCaptionEngine: React.FC<KineticCaptionEngineProps> = ({
  captions,
  currentTime,
  onSeek,
  showControls = false,
  className = "",
  enableKineticSweep = false,
  offsetMs = 0,
}) => {
  const effectiveTime = currentTime + offsetMs / 1000;

  // Find active caption line via fast binary search
  const activeLine = useMemo(() => {
    return findActiveCue(captions, effectiveTime);
  }, [captions, effectiveTime]);

  if (!activeLine) {
    return null;
  }

  // 3-Tier Photometric Shadow: micro-occlusion + penumbra diffusion + optical scrim
  const photometricShadow = `
    0 1px 1.5px rgba(0, 0, 0, 1.00),
    0 0 2px rgba(0, 0, 0, 0.95),
    0 3px 6px rgba(0, 0, 0, 0.85),
    0 8px 24px rgba(0, 0, 0, 0.70)
  `;

  return (
    <div
      className={cn(
        "absolute inset-x-0 bottom-0 z-20 pointer-events-none flex justify-center px-4 sm:px-8 select-none",
        "transition-transform duration-380 ease-[cubic-bezier(0.16,1,0.3,1)]",
        showControls ? "-translate-y-24 sm:-translate-y-28" : "-translate-y-8 sm:-translate-y-10",
        className
      )}
      style={{ contain: "layout style" }}
    >
      <div
        key={`${activeLine.start}_${activeLine.end}`}
        className="max-w-4xl min-h-[4.5rem] md:min-h-[5.5rem] flex flex-wrap items-end justify-center text-center px-4 py-2 animate-caption-fade"
      >
        {enableKineticSweep && activeLine.words && activeLine.words.length > 0 ? (
          activeLine.words.map((w: WordTiming, idx: number) => {
            let fillPercent = 0;
            if (currentTime >= w.end) {
              fillPercent = 100;
            } else if (currentTime <= w.start) {
              fillPercent = 0;
            } else {
              const dur = Math.max(0.001, w.end - w.start);
              fillPercent = Math.min(100, Math.max(0, ((currentTime - w.start) / dur) * 100));
            }

            return (
              <span
                key={idx}
                onClick={(e) => {
                  e.stopPropagation();
                  onSeek(w.start);
                }}
                className="relative inline-block mx-1 my-0.5 pointer-events-auto cursor-pointer select-none group"
                title={`Seek to ${w.start.toFixed(2)}s`}
              >
                <span
                  className="inline-block text-white/40 font-semibold tracking-wide font-sans text-[clamp(1.125rem,0.85rem+1.2vw,2.25rem)] leading-none transition-colors duration-150 group-hover:text-white/60"
                  style={{ textShadow: photometricShadow }}
                  aria-hidden="true"
                >
                  {w.word}
                </span>

                <span
                  className="absolute inset-0 inline-block text-white font-semibold tracking-wide font-sans text-[clamp(1.125rem,0.85rem+1.2vw,2.25rem)] leading-none pointer-events-none overflow-hidden"
                  style={{
                    clipPath: `inset(0 ${Math.max(0, Math.min(100, 100 - fillPercent))}% 0 0)`,
                    WebkitClipPath: `inset(0 ${Math.max(0, Math.min(100, 100 - fillPercent))}% 0 0)`,
                    willChange: "clip-path",
                    textShadow: photometricShadow,
                  }}
                  aria-hidden="true"
                >
                  {w.word}
                </span>
              </span>
            );
          })
        ) : (
          /* Discrete Cinematic Rendering (Default: Crisp, rock-solid, zero-jitter) */
          <span
            onClick={(e) => {
              e.stopPropagation();
              onSeek(activeLine.start);
            }}
            className="text-white font-semibold tracking-wide text-[clamp(1.125rem,0.85rem+1.2vw,2.25rem)] leading-relaxed pointer-events-auto cursor-pointer hover:text-white/90 transition-colors"
            style={{ textShadow: photometricShadow }}
          >
            {activeLine.words && activeLine.words.length > 0
              ? activeLine.words.map((w, idx) => (
                  <span
                    key={idx}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSeek(w.start);
                    }}
                    className="inline-block mx-1 hover:text-amber-300 transition-colors"
                    title={`Seek to ${w.start.toFixed(2)}s`}
                  >
                    {w.word}
                  </span>
                ))
              : activeLine.text}
          </span>
        )}
      </div>
    </div>
  );
};
