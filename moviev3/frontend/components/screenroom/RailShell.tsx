"use client";

import React, { useRef } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { SectionHeading } from "./primitives/SectionHeading";

interface RailShellProps {
  eyebrow?: string;
  eyebrowTone?: "gilt" | "muted";
  title: string;
  count?: number | null;
  children: React.ReactNode;
}

/** Edge-bleed rail: titles align to container, track bleeds to edges. */
export function RailShell({ eyebrow, eyebrowTone, title, count, children }: RailShellProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);

  const scrollBy = (direction: 1 | -1) => {
    const track = trackRef.current;
    if (!track) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    track.scrollBy({
      left: direction * (track.clientWidth - 96),
      behavior: reduce ? "auto" : "smooth",
    });
  };

  return (
    <section>
      <div className="mx-auto max-w-[1440px] px-5 lg:px-16">
        <SectionHeading eyebrow={eyebrow} eyebrowTone={eyebrowTone} title={title} count={count} />
      </div>
      <div className="group/rail relative mt-5">
        <div ref={trackRef} className="scrollbar-none flex snap-x gap-3 overflow-x-auto px-5 pb-1 lg:px-16">
          {children}
        </div>
        <button
          type="button"
          aria-label="Scroll row left"
          onClick={() => scrollBy(-1)}
          className="sr-focusable absolute left-2 top-1/2 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/[0.12] bg-[#16181D]/90 text-white opacity-0 shadow-[0_4px_12px_rgba(0,0,0,0.4)] transition-opacity duration-150 hover:border-white/[0.28] group-hover/rail:opacity-100 lg:flex"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="Scroll row right"
          onClick={() => scrollBy(1)}
          className="sr-focusable absolute right-2 top-1/2 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/[0.12] bg-[#16181D]/90 text-white opacity-0 shadow-[0_4px_12px_rgba(0,0,0,0.4)] transition-opacity duration-150 hover:border-white/[0.28] group-hover/rail:opacity-100 lg:flex"
        >
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}
