"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { SectionHeading } from "./primitives/SectionHeading";

interface RailShellProps {
  eyebrow?: string;
  eyebrowTone?: "gilt" | "muted" | "plain";
  title: string;
  count?: number | null;
  className?: string;
  children: React.ReactNode;
}

/** Edge-bleed rail: titles align to container, track bleeds to edges. */
export function RailShell({ eyebrow, title, count, className, children }: RailShellProps) {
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
    "sr-focusable absolute top-[35%] z-30 hidden h-24 w-12 -translate-y-1/2 items-center justify-center rounded-full border border-[#333333] bg-[#222222] text-white transition-opacity duration-150 ease-out hover:bg-[#2A2A2A] group-hover/rail:opacity-100 lg:flex";

  return (
    <section className={className}>
      <div className="mx-auto max-w-[1280px] px-5 lg:px-6">
        <SectionHeading eyebrow={eyebrow} title={title} count={count} />
      </div>
      <div className="group/rail relative mt-5">
        <div
          ref={trackRef}
          onScroll={syncEdges}
          className="scrollbar-none flex snap-x gap-3 overflow-x-auto px-5 py-2 lg:pl-[max(1.5rem,calc((100vw-1280px)/2+1.5rem))] lg:pr-6"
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
