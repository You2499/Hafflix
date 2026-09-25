"use client";

import React from "react";

interface TileSkeletonProps {
  layout?: "wide" | "poster";
  showTreatmentHint?: boolean;
}

/**
 * Static 16:9 movie tile wireframe.
 * Geometry identically matches PosterCard.tsx (aspect-video, rounded-[16px]).
 * Base tone: #141414 with #1E1E1E treatment silhouette.
 * CLS = 0. No shimmer, no pulsing.
 */
export function TileSkeleton({ layout = "wide", showTreatmentHint = true }: TileSkeletonProps) {
  if (layout === "poster") {
    return (
      <div aria-hidden="true" className="w-full">
        <div className="relative aspect-[2/3] w-full overflow-hidden rounded-[16px] bg-[#141414] ring-1 ring-inset ring-white/[0.04]">
          {showTreatmentHint && (
            <div className="absolute inset-x-6 bottom-4 flex justify-center">
              <div className="h-4 w-3/5 max-w-[140px] rounded bg-[#1E1E1E]" />
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div aria-hidden="true" className="w-full">
      <div className="relative aspect-video w-full overflow-hidden rounded-[16px] bg-[#141414] ring-1 ring-inset ring-white/[0.04]">
        {showTreatmentHint && (
          <div className="absolute bottom-3 left-3 sm:bottom-3.5 sm:left-3.5">
            <div className="h-3.5 sm:h-4 w-20 sm:w-24 rounded bg-[#1E1E1E]" />
          </div>
        )}
      </div>
    </div>
  );
}
