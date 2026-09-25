"use client";

import React from "react";

/**
 * Static Structural Hero Wireframe Loader:
 * Mirrors the exact 560px/620px geometry, padding, card constraints, and row spacing
 * of Spotlight. Zero pulsing, zero shimmer, zero cumulative layout shift (CLS = 0).
 */
export function SpotlightSkeleton() {
  return (
    <section
      aria-busy="true"
      aria-label="Loading featured title"
      className="relative w-full overflow-hidden bg-[#0A0A0A]"
    >
      <p role="status" className="sr-only">
        Loading featured title
      </p>

      {/* Structural backdrop silhouette */}
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[#121212]"
      >
        <div className="absolute inset-0 scrim-hero-bottom" />
        <div className="absolute inset-y-0 left-0 hidden lg:block lg:w-[55%] xl:w-[50%] scrim-hero-left" />
      </div>

      {/* Geometry matches uncaged Spotlight exactly */}
      <div
        aria-hidden="true"
        className="relative z-10 flex min-h-[300px] sm:min-h-[360px] md:min-h-[440px] lg:min-h-[500px] w-full flex-col justify-end px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14 pb-4 sm:pb-5 lg:pb-6 pt-14 sm:pt-18"
      >
        <div className="w-full max-w-[620px] lg:max-w-[700px] space-y-4">
          {/* Title treatment / headline placeholder */}
          <div className="h-[56px] sm:h-[80px] md:h-[105px] lg:h-[130px] w-3/4 max-w-[420px] rounded-md bg-[#1C1C1C]" />

          {/* Metadata line placeholder */}
          <div className="h-4 w-1/2 max-w-[260px] rounded bg-[#1C1C1C]" />

          {/* 3-line synopsis placeholder matching body-md 16px/1.4 */}
          <div className="space-y-2 pt-1 max-w-[560px]">
            <div className="h-4 w-full rounded bg-[#181818]" />
            <div className="h-4 w-[92%] rounded bg-[#181818]" />
            <div className="h-4 w-[65%] rounded bg-[#181818]" />
          </div>

          {/* Action buttons cluster placeholder */}
          <div className="flex items-center gap-3 pt-3">
            <div className="h-11 w-32 rounded-[16px] bg-[#222222]" />
            <div className="h-9 w-28 rounded-[16px] bg-[#181818]" />
          </div>
        </div>
      </div>
    </section>
  );
}
