"use client";

import { Check } from "lucide-react";

export interface SubtitleTrackOption {
  index: number;
  label: string;
  language: string;
  active: boolean;
}

interface SubtitleMenuProps {
  tracks: SubtitleTrackOption[];
  onSelectTrack: (index: number) => void;
  offsetMs: number;
  onOffsetChange: (offsetMs: number) => void;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
}

export function SubtitleMenu({
  tracks,
  onSelectTrack,
  offsetMs,
  onOffsetChange,
  open,
  onToggle,
  onClose,
}: SubtitleMenuProps) {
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
    <div className="relative">
      <button
        type="button"
        onClick={onToggle}
        className="sr-focusable flex items-center gap-1.5 rounded-full px-3 py-1.5 font-sans text-xs font-medium text-white/80 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white border border-transparent hover:border-[#333333]"
        aria-label="Subtitles"
        aria-expanded={open}
      >
        <span>Subtitles</span>
        {!off && <span className="h-1.5 w-1.5 rounded-full bg-[#E60023]" />}
      </button>

      {open && (
        <>
          <button
            type="button"
            aria-label="Close subtitles menu"
            tabIndex={-1}
            onClick={onClose}
            className="fixed inset-0 z-40 cursor-default"
          />
          <div className="absolute bottom-full right-0 z-50 mb-3 w-64 overflow-hidden rounded-[16px] bg-[#242424] ring-1 ring-inset ring-white/10 shadow-2xl shadow-black/80">
            <div className="max-h-52 space-y-0.5 overflow-y-auto p-2 scrollbar-none">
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

            <div className="border-t border-[#333333] bg-[#1C1C1C]/60 p-2.5">
              <div className="flex items-center justify-between px-1 font-sans text-[11px] text-[#8E8E8E]">
                <span className="font-semibold uppercase tracking-wider text-[10px]">Sync Offset</span>
                <span className="tnum font-sans text-white/90 font-medium">
                  {offsetMs > 0 ? `+${offsetMs} ms` : `${offsetMs} ms`}
                </span>
              </div>
              <div className="mt-2 flex gap-1.5">
                <button
                  type="button"
                  onClick={() => onOffsetChange(offsetMs - 50)}
                  className="tnum flex-1 rounded-[8px] bg-[#242424] border border-[#333333] py-1 text-center font-sans text-xs text-[#D4D4D4] transition-colors duration-150 ease-out hover:bg-[#2E2E2E] hover:text-white"
                >
                  -50 ms
                </button>
                <button
                  type="button"
                  onClick={() => onOffsetChange(0)}
                  className="rounded-[8px] bg-[#242424] border border-[#333333] px-2.5 py-1 text-center font-sans text-xs text-[#D4D4D4] transition-colors duration-150 ease-out hover:bg-[#2E2E2E] hover:text-white"
                >
                  Reset
                </button>
                <button
                  type="button"
                  onClick={() => onOffsetChange(offsetMs + 50)}
                  className="tnum flex-1 rounded-[8px] bg-[#242424] border border-[#333333] py-1 text-center font-sans text-xs text-[#D4D4D4] transition-colors duration-150 ease-out hover:bg-[#2E2E2E] hover:text-white"
                >
                  +50 ms
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
