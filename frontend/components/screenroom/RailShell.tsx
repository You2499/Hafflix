"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { SectionHeading } from "./primitives/SectionHeading";

interface RailShellProps {
  eyebrow?: string;
  eyebrowTone?: "gilt" | "muted";
  title: string;
  count?: number | null;
  className?: string;
  children: React.ReactNode;
}

/** Edge-bleed rail: titles align to container, track bleeds to edges. */
export function RailShell({ eyebrow, eyebrowTone, title, count, className, children }: RailShellProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const syncEdges = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    setCanLeft(track.scrollLeft > 8);
    setCanRight(track.scrollLeft + track.clientWidth < track.scrollWidth - 8);
  }, []);

  useEffect(() => {
    syncEdges();
    window.addEventListener("resize", syncEdges);
    return () => window.removeEventListener("resize", syncEdges);
  }, [syncEdges, children]);

  const scrollBy = (direction: 1 | -1) => {
    const track = trackRef.current;
    if (!track) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    track.scrollBy({
      left: direction * (track.clientWidth - 96),
      behavior: reduce ? "auto" : "smooth",
    });
  };

  const shifterClass =
    "sr-focusable absolute top-[35%] z-30 hidden h-24 w-12 -translate-y-1/2 items-center justify-center rounded-full border border-white/10 bg-[#1d1d20]/90 text-white shadow-[0_8px_24px_rgba(0,0,0,0.55)] backdrop-blur-md transition-opacity duration-150 hover:bg-[#2a2a2e]/95 group-hover/rail:opacity-100 lg:flex";

  return (
    <section className={className}>
      <div className="mx-auto max-w-[1440px] px-5 lg:px-16">
        <SectionHeading eyebrow={eyebrow} eyebrowTone={eyebrowTone} title={title} count={count} />
      </div>
      <div className="group/rail relative mt-5">
        <div
          ref={trackRef}
          onScroll={syncEdges}
          // py-3 (not py-1): lifted cards rise 6px and grow ~4px on hover;
          // the track clips vertically (overflow-x-auto forces it), so the
          // headroom lives here rather than in smaller transforms.
          className="scrollbar-none flex snap-x gap-3 overflow-x-auto py-3 pl-5 pr-5 lg:pl-[max(4rem,calc((100vw-1440px)/2+4rem))] lg:pr-16"
        >
          {children}
        </div>
        {canLeft && (
          <button
            type="button"
            aria-label="Scroll row left"
            onClick={() => scrollBy(-1)}
            className={`${shifterClass} left-3 opacity-0`}
          >
            <ChevronLeft className="h-6 w-6" aria-hidden="true" />
          </button>
        )}
        {canRight && (
          <button
            type="button"
            aria-label="Scroll row right"
            onClick={() => scrollBy(1)}
            className={`${shifterClass} right-3 opacity-0`}
          >
            <ChevronRight className="h-6 w-6" aria-hidden="true" />
          </button>
        )}
      </div>
    </section>
  );
}
