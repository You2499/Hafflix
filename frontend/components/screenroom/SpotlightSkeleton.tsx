"use client";

import React from "react";

/** Hero-shaped loader: same 560px geometry + panel rows as Spotlight. Static. */
export function SpotlightSkeleton() {
  return (
    <section
      aria-busy="true"
      aria-label="Loading featured title"
      className="relative w-full overflow-hidden bg-[#0F0F0F]"
    >
      <p role="status" className="sr-only">
        Loading featured title
      </p>
      <div
        aria-hidden="true"
        className="mx-auto flex min-h-[560px] w-full max-w-[1280px] flex-col justify-end px-5 pb-16 pt-20 lg:px-6"
      >
        <div className="max-w-[600px] space-y-3 rounded-xl border border-[#222222] bg-[#181818] p-6">
          <div className="h-12 w-3/4 rounded-md bg-[#222222]" />
          <div className="h-[13px] w-1/2 rounded bg-[#222222]" />
          <div className="flex items-center gap-3 pt-3">
            <div className="h-12 w-40 rounded-md bg-[#222222]" />
            <div className="h-12 w-32 rounded-md bg-[#222222]" />
          </div>
        </div>
      </div>
    </section>
  );
}
