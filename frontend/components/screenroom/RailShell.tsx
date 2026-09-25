"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { SectionHeading } from "./primitives/SectionHeading";

interface RailShellProps {
  eyebrow?: string;
  eyebrowTone?: "gilt" | "muted" | "plain";
  title: string;
  className?: string;
  children: React.ReactNode;
}

/**
 * Edge-bleed rail:
 * - Pure Inter heading without count clutter
 * - Shifted to left with standard cinematic gutter (px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14)
 * - Trackpad swipe physics with overscroll-x-contain
 * - Vertical pill navigation paddles (full card height clickable area, animated row sliding)
 * - Hidden on mobile viewports (<768px) where users swipe with touch
 */
export function RailShell({ eyebrow, title, className, children }: RailShellProps) {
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

  const slideRow = (direction: 1 | -1) => {
    const track = trackRef.current;
    if (!track) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const cards = track.querySelectorAll<HTMLElement>("article");
    if (cards.length >= 2) {
      const r0 = cards[0].getBoundingClientRect();
      const r1 = cards[1].getBoundingClientRect();
      const cardPitch = Math.abs(r1.left - r0.left);
      if (cardPitch > 0) {
        // Number of cards visible across the track clientWidth
        const visibleCards = Math.max(1, Math.floor(track.clientWidth / cardPitch));
        // Slide by (visibleCards - 1) cards so the last card becomes the first card of the next section
        const stepCards = Math.max(1, visibleCards - 1);
        track.scrollBy({
          left: direction * stepCards * cardPitch,
          behavior: reduce ? "auto" : "smooth",
        });
        return;
      }
    }

    track.scrollBy({
      left: direction * (track.clientWidth - 80),
      behavior: reduce ? "auto" : "smooth",
    });
  };

  return (
    <section className={className ?? "mt-5 sm:mt-6 md:mt-7"}>
      <div className="px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14">
        <SectionHeading eyebrow={eyebrow} title={title} />
      </div>
      <div className="group/rail relative mt-3.5 sm:mt-4">
        <div
          ref={trackRef}
          onScroll={syncEdges}
          className="scrollbar-none overscroll-x-contain flex snap-x gap-3 sm:gap-3.5 overflow-x-auto px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14 py-3.5 -my-1.5 scroll-pl-5 sm:scroll-pl-8 md:scroll-pl-10 lg:scroll-pl-12 xl:scroll-pl-14"
        >
          {children}
        </div>

        {/* Left Paddle: Full card-height clickable area with vertical capsule pill */}
        {canLeft && (
          <button
            type="button"
            aria-label={`Scroll ${title} left`}
            onClick={() => slideRow(-1)}
            className="group/paddle absolute left-0 inset-y-0 z-30 hidden md:flex w-12 sm:w-14 items-center justify-start pl-1 sm:pl-2 bg-gradient-to-r from-[#0A0A0A]/85 via-[#0A0A0A]/40 to-transparent cursor-pointer select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            <div className="flex h-20 sm:h-24 w-8 sm:w-9 items-center justify-center rounded-full bg-[#1C1C1C]/90 border border-white/20 text-white shadow-[0_8px_24px_rgba(0,0,0,0.85)] transition-all duration-150 ease-out group-hover/paddle:scale-105 group-hover/paddle:bg-[#282828] group-hover/paddle:border-white/40 group-active/paddle:scale-95">
              <ChevronLeft className="h-5 w-5 sm:h-6 sm:w-6 stroke-[2.5]" aria-hidden="true" />
            </div>
          </button>
        )}

        {/* Right Paddle: Full card-height clickable area with vertical capsule pill */}
        {canRight && (
          <button
            type="button"
            aria-label={`Scroll ${title} right`}
            onClick={() => slideRow(1)}
            className="group/paddle absolute right-0 inset-y-0 z-30 hidden md:flex w-12 sm:w-14 items-center justify-end pr-1 sm:pr-2 bg-gradient-to-l from-[#0A0A0A]/85 via-[#0A0A0A]/40 to-transparent cursor-pointer select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            <div className="flex h-20 sm:h-24 w-8 sm:w-9 items-center justify-center rounded-full bg-[#1C1C1C]/90 border border-white/20 text-white shadow-[0_8px_24px_rgba(0,0,0,0.85)] transition-all duration-150 ease-out group-hover/paddle:scale-105 group-hover/paddle:bg-[#282828] group-hover/paddle:border-white/40 group-active/paddle:scale-95">
              <ChevronRight className="h-5 w-5 sm:h-6 sm:w-6 stroke-[2.5]" aria-hidden="true" />
            </div>
          </button>
        )}
      </div>
    </section>
  );
}
