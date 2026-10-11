"use client";

import { Check, Settings2 } from "lucide-react";
import { useEffect, useRef } from "react";
import type { MediaFamily } from "@/types/v3";
import { FAMILY_PREFERENCE, familyDecodable } from "@/core/playback/MediaFamilySelector";
import { useCapability } from "@/lib/capability";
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
  /** Manual pick awaiting engine commit (deep buffer can legitimately delay it). */
  pending?: LockedQuality | null;
  onSelectAuto: () => void;
  onSelectLevel: (family: MediaFamily, index: number) => void;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  /**
   * Admin feature-flag gate (Flags tab → quality-menu). The button stays
   * mounted but inert when false — Auto ABR owns the ladder.
   */
  disabled?: boolean;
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
  pending,
  onSelectAuto,
  onSelectLevel,
  open,
  onToggle,
  onClose,
  disabled = false,
}: QualityMenuProps) {
  const ordered = FAMILY_PREFERENCE.filter(
    (f) => availableFamilies.includes(f) && (familyLevels[f]?.length ?? 0) > 0,
  );
  // Decoders vary: hide families this device cannot play (except the
  // current one, so you can always see where you are) so a manual pick
  // can never strand playback. While the shared probe is still resolving,
  // everything stays selectable.
  const { capability } = useCapability();
  const visibleOrdered = ordered.filter(
    (f) =>
      f === currentFamily ||
      !capability ||
      familyDecodable(capability, f),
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
      ? labelFor(locked.family, lockedLevel)
      : "Quality";

  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutsideClick = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener("pointerdown", handleOutsideClick);
    return () => {
      document.removeEventListener("pointerdown", handleOutsideClick);
    };
  }, [open, onClose]);

  const rowClass = (isSelected: boolean) =>
    `flex w-full items-center justify-between rounded-[8px] px-3 py-2 text-left font-sans text-xs transition-colors duration-150 ease-out ${
      isSelected
        ? "bg-[#282828] font-semibold text-white"
        : "text-[#A8A8A8] hover:bg-[#1C1C1C] hover:text-white"
    }`;

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={onToggle}
        disabled={disabled}
        className="sr-focusable flex items-center gap-1.5 rounded-[8px] px-3 py-1.5 font-sans text-xs font-medium text-white/80 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white border border-transparent hover:border-[#333333] disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:border-transparent disabled:hover:bg-transparent disabled:hover:text-white/80"
        aria-label={disabled ? "Video quality (disabled by admin)" : "Video quality"}
        title={disabled ? "Quality selection is disabled" : undefined}
        aria-expanded={open}
        aria-disabled={disabled}
      >
        <Settings2 className="h-4 w-4" />
        <span className="hidden sm:inline">{label}</span>
      </button>

      {open && !disabled && (
        <div className="absolute bottom-full right-0 z-50 mb-2 w-64 overflow-hidden rounded-[14px] border border-[#2C2C2C] bg-[#141414] p-1.5 shadow-[0_20px_50px_rgba(0,0,0,0.95)]">
          <div className="max-h-80 space-y-0.5 overflow-y-auto scrollbar-none">
              <button
                type="button"
                onClick={() => {
                  onSelectAuto();
                  onClose();
                }}
                className={rowClass(!locked)}
              >
                <span>Auto</span>
                {!locked && <Check className="h-3.5 w-3.5 text-white" />}
              </button>

              {visibleOrdered.map((family) => {
                const levels = (familyLevels[family] ?? []).slice().sort((a, b) => b.height - a.height);
                if (levels.length === 0) return null;
                return (
                  <div key={family} className="pt-2 border-t border-[#242424] first:border-t-0 first:pt-0">
                    <p className="tnum px-3 pb-1.5 pt-1 font-sans text-[10px] uppercase font-semibold tracking-wider text-[#8E8E8E]">
                      {familyLabel(family)}
                      {family === currentFamily ? " · Active" : ""}
                    </p>
                    <div className="space-y-0.5">
                      {levels.map((level) => {
                        const selected =
                          locked?.family === family && locked?.index === level.index;
                        const isPending =
                          pending?.family === family && pending?.index === level.index;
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
                              <span className={`tnum font-sans text-[10px] ${selected ? "text-white/70" : "text-[#777777]"}`}>{costFor(level)}</span>
                            </span>
                            {isPending ? (
                              <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current opacity-60" aria-label="Switching" />
                            ) : (
                              selected && <Check className="h-3.5 w-3.5 text-white" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
      )}
    </div>
  );
}
