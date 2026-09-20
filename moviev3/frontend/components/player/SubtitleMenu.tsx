"use client";

import { useState } from "react";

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
}

export function SubtitleMenu({
  tracks,
  onSelectTrack,
  offsetMs,
  onOffsetChange,
}: SubtitleMenuProps) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className="flex items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-white/10 hover:text-white"
        aria-label="Subtitles"
      >
        <span>Subtitles</span>
        {tracks.some((t) => t.active && t.index !== -1) && (
          <span className="h-1.5 w-1.5 rounded-full bg-white" />
        )}
      </button>

      {isOpen && (
        <div className="absolute bottom-full right-0 mb-2 w-60 rounded-xl border border-white/10 bg-black/95 p-3 shadow-2xl backdrop-blur-xl">
          <div className="mb-2 flex items-center justify-between border-b border-white/10 pb-2">
            <span className="text-xs font-semibold text-zinc-400">Subtitles</span>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              className="text-xs text-zinc-500 hover:text-white"
            >
              ✕
            </button>
          </div>

          {/* Track Selection */}
          <div className="max-h-48 space-y-1 overflow-y-auto">
            <button
              type="button"
              onClick={() => onSelectTrack(-1)}
              className={`flex w-full items-center justify-between rounded px-2 py-1.5 text-xs transition ${
                !tracks.some((t) => t.active && t.index !== -1)
                  ? "bg-white/15 font-semibold text-white"
                  : "text-zinc-400 hover:bg-white/5 hover:text-white"
              }`}
            >
              <span>Off</span>
              {!tracks.some((t) => t.active && t.index !== -1) && <span>✓</span>}
            </button>

            {tracks.map((track) => (
              <button
                key={track.index}
                type="button"
                onClick={() => onSelectTrack(track.index)}
                className={`flex w-full items-center justify-between rounded px-2 py-1.5 text-xs transition ${
                  track.active
                    ? "bg-white/15 font-semibold text-white"
                    : "text-zinc-400 hover:bg-white/5 hover:text-white"
                }`}
              >
                <span>{track.label || track.language}</span>
                {track.active && <span>✓</span>}
              </button>
            ))}
          </div>

          {/* Sync Offset Nudge */}
          <div className="mt-3 border-t border-white/10 pt-2.5">
            <div className="flex items-center justify-between text-[11px] text-zinc-400">
              <span>Timing Sync</span>
              <span className="font-mono text-white">
                {offsetMs > 0 ? `+${offsetMs}ms` : `${offsetMs}ms`}
              </span>
            </div>
            <div className="mt-1.5 flex gap-1.5">
              <button
                type="button"
                onClick={() => onOffsetChange(offsetMs - 50)}
                className="flex-1 rounded bg-white/5 py-1 text-center text-xs font-mono transition hover:bg-white/10"
              >
                -50ms
              </button>
              <button
                type="button"
                onClick={() => onOffsetChange(0)}
                className="rounded bg-white/5 px-2 py-1 text-center text-xs font-mono transition hover:bg-white/10"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={() => onOffsetChange(offsetMs + 50)}
                className="flex-1 rounded bg-white/5 py-1 text-center text-xs font-mono transition hover:bg-white/10"
              >
                +50ms
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
