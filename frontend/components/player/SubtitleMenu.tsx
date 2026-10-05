"use client";

import { Check } from "lucide-react";
import { useEffect, useRef } from "react";

export interface SubtitleTrackOption {
  index: number;
  label: string;
  language: string;
  active: boolean;
}

interface SubtitleMenuProps {
  tracks: SubtitleTrackOption[];
  onSelectTrack: (index: number) => void;
  offsetMs?: number;
  onOffsetChange?: (offsetMs: number) => void;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
}

export function SubtitleMenu({
  tracks,
  onSelectTrack,
  offsetMs = 0,
  onOffsetChange,
  open,
  onToggle,
  onClose,
}: SubtitleMenuProps) {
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

  const off = !tracks.some((t) => t.active && t.index !== -1);

  const rowClass = (isSelected: boolean) =>
    `flex w-full items-center justify-between rounded-[8px] px-3 py-2 text-left font-sans text-xs transition-colors duration-150 ease-out ${
      isSelected
        ? "bg-[#282828] font-semibold text-white"
        : "text-[#A8A8A8] hover:bg-[#1C1C1C] hover:text-white"
    }`;

  const pick = (index: number) => {
    onSelectTrack(index);
    onClose();
  };

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={onToggle}
        className="sr-focusable flex items-center gap-1.5 rounded-[8px] px-3 py-1.5 font-sans text-xs font-medium text-white/80 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white border border-transparent hover:border-[#333333]"
        aria-label="Subtitles"
        aria-expanded={open}
      >
        <span>Subtitles</span>
      </button>

      {open && (
        <div className="absolute bottom-full right-0 z-50 mb-2 w-64 overflow-hidden rounded-[14px] border border-[#2C2C2C] bg-[#141414] p-1.5 shadow-[0_20px_50px_rgba(0,0,0,0.95)]">
          <div className="max-h-60 space-y-0.5 overflow-y-auto scrollbar-none">
            <button type="button" onClick={() => pick(-1)} className={rowClass(off)}>
              <span>Off</span>
              {off && <Check className="h-3.5 w-3.5 text-white" />}
            </button>

            {tracks.map((track) => (
              <button
                key={track.index}
                type="button"
                onClick={() => pick(track.index)}
                className={rowClass(track.active)}
              >
                <span className="truncate">{track.label || track.language}</span>
                {track.active && <Check className="h-3.5 w-3.5 shrink-0 text-white" />}
              </button>
            ))}

            {/* Manual A/V sync: persists across seeks (PlayerShell offsetRef),
                lets viewers correct constant source-origin offsets without
                re-encoding. Step 100ms, range ±2s, reset on double-click. */}
            {onOffsetChange ? (
              <div className="mt-1 border-t border-[#242424] pt-2">
                <div className="flex items-center justify-between px-3 pb-1.5">
                  <span className="font-sans text-[10px] uppercase font-semibold tracking-wider text-[#8E8E8E]">
                    Sync {offsetMs === 0 ? "" : `${offsetMs > 0 ? "+" : ""}${offsetMs}ms`}
                  </span>
                  {offsetMs !== 0 ? (
                    <button
                      type="button"
                      onClick={() => onOffsetChange(0)}
                      className="font-sans text-[10px] text-white/60 hover:text-white"
                    >
                      Reset
                    </button>
                  ) : null}
                </div>
                <div className="flex items-center gap-1.5 px-1">
                  <button
                    type="button"
                    onClick={() => onOffsetChange(Math.max(-2000, offsetMs - 100))}
                    className="flex-1 rounded-[6px] px-2 py-1.5 font-sans text-xs text-[#A8A8A8] hover:bg-[#1C1C1C] hover:text-white transition-colors duration-150"
                    aria-label="Subtitle 100ms earlier"
                  >
                    −100ms
                  </button>
                  <button
                    type="button"
                    onClick={() => onOffsetChange(Math.min(2000, offsetMs + 100))}
                    className="flex-1 rounded-[6px] px-2 py-1.5 font-sans text-xs text-[#A8A8A8] hover:bg-[#1C1C1C] hover:text-white transition-colors duration-150"
                    aria-label="Subtitle 100ms later"
                  >
                    +100ms
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
