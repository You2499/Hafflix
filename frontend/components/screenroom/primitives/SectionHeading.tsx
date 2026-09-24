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
          <p className="text-caption-uppercase uppercase text-white/45">
            {eyebrow}
          </p>
        )}
        <h2 className="mt-2 text-section text-white">
          {title}
          {count != null && (
            <span className="tnum ml-2 align-middle text-caption font-normal text-white/45">
              {count}
            </span>
          )}
        </h2>
      </div>
      {action && (
        <button
          type="button"
          onClick={action.onPress}
          className="sr-focusable hidden items-center gap-1 text-body-sm font-medium text-white/60 transition-colors duration-150 ease-out hover:text-white sm:flex"
        >
          {action.label}
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
