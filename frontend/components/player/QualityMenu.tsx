"use client";

import { Check, Settings2 } from "lucide-react";
import type { MediaFamily } from "@/types/v3";
import { FAMILY_PREFERENCE } from "@/core/playback/MediaFamilySelector";
import { familyCodecHdr, formatDataPerHour, formatRenditionLabel } from "@/lib/formatters";

export interface QualityLevel {
  index: number;
  height: number;
  width?: number;
  bitrate?: number;
  averageBitrate?: number | null;
  name?: string;
}

export interface LockedQuality {
  family: MediaFamily;
  index: number;
}

interface QualityMenuProps {
  currentFamily: MediaFamily | null;
  /** All rungs per family, parsed from each published master playlist. */
  familyLevels: Record<string, QualityLevel[]>;
  availableFamilies: MediaFamily[];
  locked: LockedQuality | null;
  onSelectAuto: () => void;
  onSelectLevel: (family: MediaFamily, index: number) => void;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
}

function familyLabel(family: MediaFamily): string {
  const { codec, hdr } = familyCodecHdr(family);
  const codecLabel = codec === "h264" ? "H.264" : codec.toUpperCase();
  return `${codecLabel} · ${hdr}`;
}

export function QualityMenu({
  currentFamily,
  familyLevels,
  availableFamilies,
  locked,
  onSelectAuto,
  onSelectLevel,
  open,
  onToggle,
  onClose,
}: QualityMenuProps) {
  const ordered = FAMILY_PREFERENCE.filter(
    (f) => availableFamilies.includes(f) && (familyLevels[f]?.length ?? 0) > 0,
  );
  // Families with no parsed manifest yet still get a section once levels
  // arrive; the current family always renders (its live levels come from
  // the hls-levels event even if the pre-parse failed).
  if (currentFamily && !ordered.includes(currentFamily)) {
    ordered.push(currentFamily);
  }

  const labelFor = (family: MediaFamily, level: QualityLevel): string => {
    const { codec, hdr } = familyCodecHdr(family);
    return formatRenditionLabel(level.width ?? null, level.height, codec, hdr).tierShort;
  };
  // Data cost comes from the MEASURED average, never the cap: peak/cap
  // overstates the top rung 2.7–3.6x. Audio excluded here (track-
  // dependent); the exact per-track total lives in the stats panel.
  const costFor = (level: QualityLevel): string =>
    formatDataPerHour(level.averageBitrate ?? level.bitrate ?? null);

  const lockedLevels = locked ? familyLevels[locked.family] ?? [] : [];
  const lockedLevel = lockedLevels.find((item) => item.index === locked?.index);
  const label = !locked
    ? "Auto"
    : lockedLevel
      ? `${lockedLevel.height}p`
      : "Quality";

  const rowClass = (isSelected: boolean) =>
    `flex w-full items-center justify-between rounded-md px-3 py-2 text-left font-sans text-sm transition-colors duration-150 ease-out ${
      isSelected
        ? "bg-white font-medium text-black"
        : "text-white/75 hover:bg-white/10 hover:text-white"
    }`;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={onToggle}
        className="sr-focusable flex items-center gap-1.5 rounded-md px-2.5 py-2 font-sans text-xs font-medium text-white/80 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white"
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
          <div className="absolute bottom-full right-0 z-50 mb-3 w-60 overflow-hidden rounded-xl border border-[#333333] bg-[#181818]">
            <div className="max-h-80 space-y-0.5 overflow-y-auto p-2">
              <button
                type="button"
                onClick={() => {
                  onSelectAuto();
                  onClose();
                }}
                className={rowClass(!locked)}
              >
                Auto
                {!locked && <Check className="h-4 w-4" />}
              </button>

              {ordered.map((family) => {
                const levels = (familyLevels[family] ?? []).slice().sort((a, b) => b.height - a.height);
                if (levels.length === 0) return null;
                return (
                  <div key={family} className="pt-1.5">
                    <p className="tnum px-3 pb-1 font-sans text-[10px] uppercase tracking-[0.08em] text-white/40">
                      {familyLabel(family)}
                      {family === currentFamily ? " · Playing" : ""}
                    </p>
                    {levels.map((level) => {
                      const selected =
                        locked?.family === family && locked?.index === level.index;
                      return (
                        <button
                          key={`${family}-${level.index}`}
                          type="button"
                          onClick={() => {
                            onSelectLevel(family, level.index);
                            onClose();
                          }}
                          className={rowClass(selected)}
                        >
                          <span className="flex items-baseline gap-2">
                            <span>{labelFor(family, level)}</span>
                            <span className="tnum font-sans text-[10px] text-white/40">{costFor(level)}</span>
                          </span>
                          {selected && <Check className="h-4 w-4" />}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
