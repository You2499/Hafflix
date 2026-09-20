"use client";

import { useState } from "react";
import { Check, Settings2 } from "lucide-react";

export interface QualityLevel {
  index: number;
  height: number;
  width?: number;
  bitrate?: number;
  name?: string;
}

interface QualityMenuProps {
  levels: QualityLevel[];
  currentLevel: number;
  onSelectLevel: (index: number) => void;
  activeHeight?: number;
  activeBitrate?: number;
}

function formatBitrate(bps?: number): string {
  if (!bps || bps <= 0) return "";
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(1)} Mbps`;
  return `${Math.round(bps / 1000)} kbps`;
}

function formatResolutionTier(height: number): string {
  if (height >= 2000) return `${height}p · 4K UHD`;
  if (height >= 1300) return `${height}p · 2K`;
  if (height >= 1000) return `${height}p · Full HD`;
  if (height >= 650) return `${height}p · HD`;
  return `${height}p · SD`;
}

export function QualityMenu({
  levels,
  currentLevel,
  onSelectLevel,
  activeHeight,
  activeBitrate,
}: QualityMenuProps) {
  const [isOpen, setIsOpen] = useState(false);

  const getLabel = () => {
    if (currentLevel === -1) {
      return activeHeight ? `Auto ${activeHeight}p` : "Auto";
    }
    const level = levels.find((item) => item.index === currentLevel);
    return level ? `${level.height}p` : "Quality";
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className="flex items-center gap-1.5 rounded-full px-2.5 py-2 text-xs font-medium text-white/80 transition hover:bg-white/10 hover:text-white"
        aria-label="Video quality"
      >
        <Settings2 className="h-4 w-4" />
        <span className="hidden font-mono sm:inline">{getLabel()}</span>
      </button>

      {isOpen && (
        <div className="absolute bottom-full right-0 mb-3 w-72 overflow-hidden rounded-2xl border border-white/10 bg-zinc-950/95 shadow-2xl backdrop-blur-xl">
          <div className="flex items-center justify-between border-b border-white/8 px-4 py-3">
            <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-white/45">
              Quality
            </span>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              className="text-white/40 hover:text-white"
            >
              ×
            </button>
          </div>

          <div className="max-h-72 space-y-0.5 overflow-y-auto p-2">
            <button
              type="button"
              onClick={() => {
                onSelectLevel(-1);
                setIsOpen(false);
              }}
              className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-sm transition ${
                currentLevel === -1
                  ? "bg-white text-black"
                  : "text-white/75 hover:bg-white/8 hover:text-white"
              }`}
            >
              <div>
                <div className="font-medium">Auto</div>
                <div className={`text-[11px] ${currentLevel === -1 ? "text-black/55" : "text-white/40"}`}>
                  {activeHeight
                    ? `Now ${formatResolutionTier(activeHeight)}${activeBitrate ? ` · ${formatBitrate(activeBitrate)}` : ""}`
                    : "Matches your connection"}
                </div>
              </div>
              {currentLevel === -1 && <Check className="h-4 w-4" />}
            </button>

            {levels
              .slice()
              .sort((a, b) => b.height - a.height)
              .map((level) => (
                <button
                  key={level.index}
                  type="button"
                  onClick={() => {
                    onSelectLevel(level.index);
                    setIsOpen(false);
                  }}
                  className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-sm transition ${
                    currentLevel === level.index
                      ? "bg-white text-black"
                      : "text-white/75 hover:bg-white/8 hover:text-white"
                  }`}
                >
                  <div>
                    <div className="font-medium">{formatResolutionTier(level.height)}</div>
                    {level.bitrate ? (
                      <div className={`text-[11px] ${currentLevel === level.index ? "text-black/55" : "text-white/40"}`}>
                        {formatBitrate(level.bitrate)}
                      </div>
                    ) : null}
                  </div>
                  {currentLevel === level.index && <Check className="h-4 w-4" />}
                </button>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
