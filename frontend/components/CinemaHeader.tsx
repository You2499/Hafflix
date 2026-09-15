"use client";

import React from "react";

interface CinemaHeaderProps {
  title?: string;
  year?: number | string;
  visible: boolean;
}

export const CinemaHeader: React.FC<CinemaHeaderProps> = ({
  title = "Ready to play",
  year,
  visible,
}) => {
  return (
    <header
      className={`absolute inset-x-0 top-0 z-30 flex items-center justify-between px-6 py-4 bg-gradient-to-b from-[#08080A]/90 via-[#08080A]/40 to-transparent transition-opacity duration-300 pointer-events-none ${
        visible ? "opacity-100" : "opacity-0"
      }`}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Movie Title & Release Year */}
      <div className="flex items-center space-x-2.5 pointer-events-auto select-none">
        <span className="text-sm md:text-base font-semibold text-white tracking-tight">
          {title}
        </span>
        {year && (
          <>
            <span className="text-zinc-500 text-xs">•</span>
            <span className="text-xs font-mono text-zinc-400 tabular-nums">
              {year}
            </span>
          </>
        )}
      </div>

      {/* No Admin button on homepage per user instruction */}
      <div className="pointer-events-none" />
    </header>
  );
};
