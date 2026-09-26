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
    `flex w-full items-center justify-between rounded-[12px] px-3 py-2 text-left font-sans text-xs transition-colors duration-150 ease-out ${
      isSelected
        ? "bg-white font-semibold text-black shadow-sm"
        : "text-[#D4D4D4] hover:bg-[#2E2E2E] hover:text-white"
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
        className="sr-focusable flex items-center gap-1.5 rounded-full px-3 py-1.5 font-sans text-xs font-medium text-white/80 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white border border-transparent hover:border-[#333333]"
        aria-label="Subtitles"
        aria-expanded={open}
      >
        <span>Subtitles</span>
      </button>

      {open && (
        <div className="absolute bottom-full right-0 z-50 mb-3 w-64 overflow-hidden rounded-[16px] bg-[#242424] border border-[#333333] shadow-xl shadow-black/60 transform-gpu">
          <div className="max-h-60 space-y-0.5 overflow-y-auto p-2 scrollbar-none">
            <button type="button" onClick={() => pick(-1)} className={rowClass(off)}>
              <span>Off</span>
              {off && <Check className="h-3.5 w-3.5" />}
            </button>

            {tracks.map((track) => (
              <button
                key={track.index}
                type="button"
                onClick={() => pick(track.index)}
                className={rowClass(track.active)}
              >
                <span className="truncate">{track.label || track.language}</span>
                {track.active && <Check className="h-3.5 w-3.5 shrink-0" />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
