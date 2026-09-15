"use client";

import React from "react";
import { Film } from "lucide-react";

export const CinemaStandby: React.FC = () => {
  return (
    <div className="relative h-dvh w-full flex flex-col items-center justify-center bg-[#08080A] text-center px-6 select-none">
      <div className="flex flex-col items-center max-w-sm space-y-4">
        {/* Subtle, quiet monochrome emblem */}
        <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900/60 text-zinc-400">
          <Film className="h-5 w-5 stroke-[1.5]" />
        </div>

        {/* Crisp, human typography */}
        <div className="space-y-1">
          <h1 className="text-base font-semibold text-white tracking-tight">
            Ready to play
          </h1>
          <p className="text-xs text-zinc-500">
            No movie loaded yet.
          </p>
        </div>
      </div>
    </div>
  );
};
