"use client";

import React from "react";

export function TileSkeleton({ layout }: { layout: "poster" | "wide" }) {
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
      <div className="mt-3 space-y-2">
        <div className="sr-skeleton h-[14px] w-3/5" />
        <div className="sr-skeleton h-[10px] w-2/5" />
      </div>
    </div>
  );
}
