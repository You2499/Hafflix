"use client";

import React from "react";

export function TileSkeleton({ layout }: { layout: "poster" | "wide" }) {
  // Rail/grid tiles carry no captions, so the skeleton is art-only —
  // text lines underneath would mimic content that never arrives.
  if (layout === "wide") {
    return (
      <div aria-hidden="true">
        <div className="sr-skeleton aspect-video w-full rounded-xl" />
      </div>
    );
  }
  return (
    <div aria-hidden="true">
      <div className="sr-skeleton aspect-[2/3] w-full" />
      <div className="mt-2.5 space-y-1.5">
        <div className="sr-skeleton h-[14px] w-3/5" />
        <div className="sr-skeleton h-[10px] w-2/5" />
      </div>
    </div>
  );
}
