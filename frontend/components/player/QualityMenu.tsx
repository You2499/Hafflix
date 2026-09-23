"use client";

import { Check, Settings2 } from "lucide-react";
import { familyCodecHdr, formatDataPerHour, formatRenditionLabel } from "@/lib/formatters";

export interface QualityLevel {
  index: number;
  height: number;
  width?: number;
  bitrate?: number;
  averageBitrate?: number | null;
  name?: string;
}

interface QualityMenuProps {
  levels: QualityLevel[];
  currentLevel: number;
  /** Active codec family (e.g. "hevc-hdr10") — disambiguates tier + data cost. */
  family: string | null;
  onSelectLevel: (index: number) => void;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
}

export function QualityMenu({
  levels,
  currentLevel,
  family,
  onSelectLevel,
  open,
  onToggle,
  onClose,
}: QualityMenuProps) {
  const { codec, hdr } = familyCodecHdr(family);
  const labelFor = (level: QualityLevel): string => {
    const label = formatRenditionLabel(level.width ?? null, level.height, codec, hdr);
    return label.tierShort;
  };
  // Data cost comes from the MEASURED average, never the cap: peak/cap
  // overstates Mutiny's top rung 2.7–3.6x. Audio excluded here (track-
  // dependent); the exact per-track total lives in the stats panel.
  const costFor = (level: QualityLevel): string => {
    const avg = level.averageBitrate ?? level.bitrate ?? null;
    return formatDataPerHour(avg);
  };
  const selected = levels.find((item) => item.index === currentLevel);
  const label = currentLevel === -1 ? "Auto" : selected ? labelFor(selected) : "Quality";
  const rows = levels.slice().sort((a, b) => b.height - a.height);

  const rowClass = (isSelected: boolean) =>
    `flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition ${
      isSelected
        ? "bg-white font-medium text-black"
        : "text-white/75 hover:bg-white/8 hover:text-white"
    }`;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={onToggle}
        className="flex items-center gap-1.5 rounded-full px-2.5 py-2 text-xs font-medium text-white/80 transition hover:bg-white/10 hover:text-white"
        aria-label="Video quality"
        aria-expanded={open}
      >
        <Settings2 className="h-4 w-4" />
        <span className="hidden sm:inline">{label}</span>
      </button>

      {open && (
        <>
          <button
            type="button"
            aria-label="Close quality menu"
            tabIndex={-1}
            onClick={onClose}
            className="fixed inset-0 z-40 cursor-default"
          />
          <div className="absolute bottom-full right-0 z-50 mb-3 w-48 overflow-hidden rounded-2xl border border-white/10 bg-zinc-950/95 shadow-2xl backdrop-blur-xl">
            <div className="max-h-72 space-y-0.5 overflow-y-auto p-2">
              <button
                type="button"
                onClick={() => {
                  onSelectLevel(-1);
                  onClose();
                }}
                className={rowClass(currentLevel === -1)}
              >
                Auto
                {currentLevel === -1 && <Check className="h-4 w-4" />}
              </button>

              {rows.map((level) => (
                <button
                  key={level.index}
                  type="button"
                  onClick={() => {
                    onSelectLevel(level.index);
                    onClose();
                  }}
                  className={rowClass(currentLevel === level.index)}
                >
                  <span className="flex items-baseline gap-2">
                    <span>{labelFor(level)}</span>
                    <span className="font-mono text-[10px] text-white/40">{costFor(level)}</span>
                  </span>
                  {currentLevel === level.index && <Check className="h-4 w-4" />}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
