"use client";

import React from "react";

interface SectionHeadingProps {
  eyebrow?: string;
  eyebrowTone?: "gilt" | "muted";
  title: string;
  count?: number | null;
  action?: { label: string; onPress: () => void };
}

export function SectionHeading({ eyebrow, eyebrowTone = "muted", title, count, action }: SectionHeadingProps) {
  return (
    <div className="flex items-end justify-between">
      <div>
        {eyebrow && (
          <p
            className={`text-[11px] font-bold uppercase tracking-[0.18em] ${
              eyebrowTone === "gilt" ? "text-[#E50914]" : "text-white/45"
            }`}
          >
            {eyebrow}
          </p>
        )}
        <h2 className="mt-2 text-[28px] font-semibold leading-none tracking-[-0.01em] text-white">
          {title}
          {count != null && (
            <span className="ml-2.5 align-middle font-mono text-xs font-normal tabular-nums text-white/45">
              {count}
            </span>
          )}
        </h2>
      </div>
      {action && (
        <button
          type="button"
          onClick={action.onPress}
          className="sr-focusable hidden items-center gap-1 text-[13px] font-medium text-white/60 transition hover:text-white sm:flex"
        >
          {action.label}
          <span aria-hidden="true">›</span>
        </button>
      )}
    </div>
  );
}
