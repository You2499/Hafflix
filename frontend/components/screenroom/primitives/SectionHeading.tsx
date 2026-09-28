"use client";

import React from "react";
import { ChevronRight } from "lucide-react";

interface SectionHeadingProps {
  eyebrow?: string;
  eyebrowTone?: "gilt" | "muted" | "plain";
  title: string;
  count?: number | null;
  action?: { label: string; onPress: () => void };
}

export function SectionHeading({ eyebrow, title, count, action }: SectionHeadingProps) {
  return (
    <div className="flex items-end justify-between">
      <div>
        {eyebrow && (
          <p className="font-sans text-[11px] font-bold uppercase tracking-[0.08em] text-[#8E8E8E]">
            {eyebrow}
          </p>
        )}
        <h2 className="mt-1 font-display text-[22px] font-semibold leading-[1.25] tracking-[-0.3px] text-white">
          {title}
        </h2>
      </div>
      {action && (
        <button
          type="button"
          onClick={action.onPress}
          className="sr-focusable hidden items-center gap-1 font-sans text-sm font-medium text-[#8E8E8E] transition-colors duration-150 ease-out hover:text-white sm:flex"
        >
          {action.label}
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
