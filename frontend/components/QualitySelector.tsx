// frontend/components/QualitySelector.tsx
"use client";

import React, { useState, useRef, useEffect, useCallback } from "react";
import { QualityOption, formatBitrate } from "@/types/quality";
import { Sliders, Check, ChevronUp, Activity } from "lucide-react";
import { cn } from "@/lib/utils";

interface QualitySelectorProps {
  options: QualityOption[];
  selectedLevelIndex: number; // -1 for Auto, 0..N for manual
  currentPlayingLevelIndex: number;
  isAuto: boolean;
  currentBitrate?: number;
  activeDimensions?: { width: number; height: number };
  onChange: (levelIndex: number) => void;
  className?: string;
}

export const QualitySelector: React.FC<QualitySelectorProps> = ({
  options = [],
  selectedLevelIndex,
  currentPlayingLevelIndex,
  isAuto,
  currentBitrate = 0,
  activeDimensions,
  onChange,
  className = "",
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // Derive active label for the trigger button
  let triggerLabel = "Auto";
  let triggerBadge = "ABR";

  if (!isAuto && selectedLevelIndex >= 0) {
    const matched = options.find((opt) => opt.levelIndex === selectedLevelIndex);
    if (matched) {
      triggerLabel = matched.label;
      triggerBadge = matched.badge || "";
    }
  } else if (isAuto && currentPlayingLevelIndex >= 0) {
    const matchedPlaying = options.find((opt) => opt.levelIndex === currentPlayingLevelIndex);
    if (matchedPlaying) {
      triggerBadge = matchedPlaying.badge || (matchedPlaying.height ? `${matchedPlaying.height}p` : "Auto");
    }
  }

  // Close popover when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isOpen]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) {
        setIsOpen(false);
      }
    },
    [isOpen]
  );

  return (
    <div
      ref={containerRef}
      onKeyDown={handleKeyDown}
      className={cn("relative inline-block text-left", className)}
    >
      {/* Trigger Button */}
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        aria-haspopup="true"
        aria-label="Select Video Quality"
        title="Video Quality (Q)"
        className={cn(
          "flex items-center space-x-1.5 px-2.5 py-2 rounded-lg border transition-colors text-xs font-medium focus:outline-none focus-visible:ring-1 focus-visible:ring-zinc-400",
          isOpen
            ? "bg-zinc-800 text-white border-zinc-700 shadow-xs"
            : !isAuto
            ? "bg-zinc-800/90 text-white border-zinc-700 hover:bg-zinc-800"
            : "bg-zinc-900/80 text-zinc-400 border-zinc-800 hover:text-white hover:bg-zinc-800"
        )}
      >
        <Sliders className="h-4 w-4" />
        <span className="font-mono text-[11px] hidden sm:inline">
          {triggerLabel}
        </span>
        {triggerBadge && (
          <span className="text-[10px] font-mono px-1 py-0.2 rounded bg-zinc-800/90 text-zinc-300 border border-zinc-700/60 hidden md:inline">
            {triggerBadge}
          </span>
        )}
        <ChevronUp
          className={cn(
            "h-3 w-3 text-zinc-400 transition-transform duration-200",
            isOpen ? "rotate-180" : ""
          )}
        />
      </button>

      {/* Popover Menu */}
      {isOpen && (
        <div
          role="menu"
          aria-orientation="vertical"
          className="absolute right-0 bottom-full mb-2 w-64 p-1.5 rounded-xl border border-zinc-800 bg-[#121215]/95 backdrop-blur-xl shadow-2xl z-50 text-white focus:outline-none"
        >
          {/* Header */}
          <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-zinc-800/80">
            <div className="flex items-center space-x-1.5">
              <Activity className="h-3.5 w-3.5 text-zinc-400" />
              <span className="text-xs font-semibold text-zinc-200">
                Stream Quality
              </span>
            </div>
            <span className="text-[10px] font-mono text-zinc-400">
              {isAuto ? "Dynamic ABR" : "Locked"}
            </span>
          </div>

          {/* Quality Options */}
          <div className="space-y-1 pt-1.5 max-h-72 overflow-y-auto" role="radiogroup">
            {options.map((opt) => {
              const isSelected = opt.isAuto
                ? isAuto
                : !isAuto && selectedLevelIndex === opt.levelIndex;

              // Sub-text details
              let subtext = "";
              if (opt.isAuto) {
                if (currentPlayingLevelIndex >= 0 && currentBitrate > 0) {
                  const playingOpt = options.find((o) => o.levelIndex === currentPlayingLevelIndex);
                  const playingRes = playingOpt ? playingOpt.label : activeDimensions ? `${activeDimensions.height}p` : "";
                  subtext = `Currently: ${playingRes} • ${formatBitrate(currentBitrate)}`;
                } else {
                  subtext = "Automatically adapts to network bandwidth";
                }
              } else {
                const formattedBps = formatBitrate(opt.bitrate);
                const resText = opt.width && opt.height ? `${opt.width}×${opt.height}` : "";
                subtext = [resText, formattedBps].filter(Boolean).join(" • ");
              }

              return (
                <button
                  key={opt.id}
                  role="radio"
                  aria-checked={isSelected}
                  onClick={() => {
                    onChange(opt.levelIndex);
                    setIsOpen(false);
                  }}
                  className={cn(
                    "w-full text-left p-2 rounded-lg border transition-colors flex items-start space-x-2.5",
                    isSelected
                      ? "bg-zinc-800 border-zinc-700 text-white shadow-xs"
                      : "bg-transparent border-transparent hover:bg-zinc-900 text-zinc-400 hover:text-zinc-200"
                  )}
                >
                  {/* Checkbox indicator */}
                  <div
                    className={cn(
                      "mt-0.5 p-0.5 rounded border transition-colors shrink-0",
                      isSelected
                        ? "bg-white border-white text-zinc-950"
                        : "bg-zinc-900 border-zinc-700 text-transparent"
                    )}
                  >
                    <Check className="h-3 w-3 stroke-[3]" />
                  </div>

                  {/* Option Label and Metadata */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold">
                        {opt.label}
                      </span>
                      {opt.badge && (
                        <span className="text-[10px] font-mono px-1 py-0.5 rounded bg-zinc-900 text-zinc-400 border border-zinc-800">
                          {opt.badge}
                        </span>
                      )}
                    </div>
                    {subtext && (
                      <p className="text-[11px] text-zinc-400 mt-0.5 leading-snug font-mono">
                        {subtext}
                      </p>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
