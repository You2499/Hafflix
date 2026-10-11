"use client";

import React from "react";
import { Skel } from "@/components/primitives/Skeleton";

/**
 * Raised Billboard Wireframe Loader:
 * Mirrors the card geometry (rounded box, 440px/560px/75vh rhythm) so the
 * skeleton swaps to content with zero layout shift (CLS = 0).
 */
export function SpotlightSkeleton() {
  return (
    <section
      aria-busy="true"
      aria-label="Loading featured title"
      className="relative w-full overflow-hidden rounded-[20px] bg-[#0A0A0A] shadow-[0_24px_80px_rgba(0,0,0,0.55)] sm:rounded-[24px]"
    >
      <p role="status" className="sr-only">
        Loading featured title
      </p>

      {/* No backdrop wash — the card shell carries geometry, bars carry life.
          Loading reads as wireframe on page black, never a gray slab. */}

      {/* Geometry matches the raised card exactly; gutters match rails */}
      {/* Top-Right Skeleton Chips: Vertically stacked matching live geometry */}
      <div className="absolute top-4 right-4 sm:top-6 sm:right-6 md:top-8 md:right-8 lg:top-8 lg:right-10 z-20 flex flex-col items-end gap-2 sm:gap-2.5 pointer-events-none">
        <Skel className="h-[30px] sm:h-11 w-44 sm:w-56 rounded-[8px] bg-[#1C1C1C]" />
        <Skel className="h-[30px] sm:h-11 w-56 sm:w-72 rounded-[8px] bg-[#1C1C1C]" />
      </div>

      <div
        aria-hidden="true"
        className="relative z-10 flex min-h-[440px] w-full flex-col justify-end px-5 pb-6 pt-16 sm:min-h-[560px] sm:px-8 sm:pb-8 md:px-10 lg:min-h-[75vh] lg:px-12 lg:pb-10 xl:px-14"
      >
        {/* One blurred system for the whole card: every block shares language,
            rate + phase, so the billboard breathes as a single calm wash */}
        <div className="w-full max-w-[620px] lg:max-w-[700px] space-y-4">
          {/* Title treatment / headline placeholder */}
          <Skel className="h-[56px] sm:h-[96px] md:h-[128px] lg:h-[160px] w-3/4 max-w-[420px] rounded-md bg-[#1C1C1C]" />

          {/* Metadata / runtime line placeholder */}
          <Skel className="h-4 w-1/2 max-w-[260px] rounded bg-[#1C1C1C]" />

          {/* 3-line synopsis placeholder matching body-md 16px/1.4 */}
          <div className="space-y-2 pt-1 max-w-[560px]">
            <Skel className="h-4 w-full rounded bg-[#181818]" />
            <Skel className="h-4 w-[92%] rounded bg-[#181818]" />
            <Skel className="h-4 w-[65%] rounded bg-[#181818]" />
          </div>

          {/* Action buttons cluster placeholder */}
          <div className="flex items-center gap-3 pt-3">
            <Skel className="h-11 sm:h-12 w-32 rounded-[8px] bg-[#222222]" />
            <Skel className="h-11 sm:h-12 w-28 rounded-[8px] bg-[#181818]" />
          </div>
        </div>
      </div>
    </section>
  );
}
