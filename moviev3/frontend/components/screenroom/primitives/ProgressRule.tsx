"use client";

import React from "react";

interface ProgressRuleProps {
  fraction: number;
  label: string;
  valuetext: string;
  tone: "signal" | "gilt" | "neutral";
  height?: number;
}

/** Shared linear progress: role + scaleX fill, truth-linear, no animation. */
export function ProgressRule({ fraction, label, valuetext, tone, height = 3 }: ProgressRuleProps) {
  const clamped = Math.max(0, Math.min(1, fraction));
  const fill =
    tone === "signal" ? "bg-[#E50914]" : tone === "gilt" ? "bg-[#E50914]" : "bg-white/[0.85]";
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped * 100)}
      aria-valuetext={valuetext}
      className="w-full overflow-hidden rounded-full bg-white/10"
      style={{ height }}
    >
      <div
        className={`h-full origin-left rounded-full transition-transform duration-150 ease-linear ${fill}`}
        style={{ transform: `scaleX(${clamped})` }}
      />
    </div>
  );
}
