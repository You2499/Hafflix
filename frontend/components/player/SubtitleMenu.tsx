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
    `flex w-full items-center justify-between rounded-md px-3 py-2 text-left font-sans text-sm transition-colors duration-150 ease-out ${
      isSelected
        ? "bg-white font-medium text-black"
        : "text-white/75 hover:bg-white/10 hover:text-white"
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
        className="sr-focusable flex items-center gap-1.5 rounded-md px-2.5 py-2 font-sans text-xs font-medium text-white/80 transition-colors duration-150 ease-out hover:bg-white/10 hover:text-white"
        aria-label="Subtitles"
        aria-expanded={open}
      >
        <span>Subtitles</span>
        {!off && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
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
          <div className="absolute bottom-full right-0 z-50 mb-3 w-60 overflow-hidden rounded-xl border border-[#333333] bg-[#181818]">
            <div className="max-h-48 space-y-0.5 overflow-y-auto p-2">
              <button type="button" onClick={() => pick(-1)} className={rowClass(off)}>
                Off
                {off && <Check className="h-4 w-4" />}
              </button>

              {tracks.map((track) => (
                <button
                  key={track.index}
                  type="button"
                  onClick={() => pick(track.index)}
                  className={rowClass(track.active)}
                >
                  <span className="truncate">{track.label || track.language}</span>
                  {track.active && <Check className="h-4 w-4 shrink-0" />}
                </button>
              ))}
            </div>

            <div className="border-t border-[#222222] p-2">
              <div className="flex items-center justify-between px-1 font-sans text-[11px] text-white/40">
                <span>Sync</span>
                <span className="tnum font-sans text-white/70">
                  {offsetMs > 0 ? `+${offsetMs} ms` : `${offsetMs} ms`}
                </span>
              </div>
              <div className="mt-1.5 flex gap-1.5">
                <button
                  type="button"
                  onClick={() => onOffsetChange(offsetMs - 50)}
                  className="tnum flex-1 rounded-md bg-[#222222] py-1.5 text-center font-sans text-xs text-white/75 transition-colors duration-150 ease-out hover:bg-[#2A2A2A] hover:text-white"
                >
                  -50 ms
                </button>
                <button
                  type="button"
                  onClick={() => onOffsetChange(0)}
                  className="rounded-md bg-[#222222] px-2.5 py-1.5 text-center font-sans text-xs text-white/75 transition-colors duration-150 ease-out hover:bg-[#2A2A2A] hover:text-white"
                >
                  Reset
                </button>
                <button
                  type="button"
                  onClick={() => onOffsetChange(offsetMs + 50)}
                  className="tnum flex-1 rounded-md bg-[#222222] py-1.5 text-center font-sans text-xs text-white/75 transition-colors duration-150 ease-out hover:bg-[#2A2A2A] hover:text-white"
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
