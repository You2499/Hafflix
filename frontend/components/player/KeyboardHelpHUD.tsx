"use client";

import { useEffect } from "react";
import { X, Keyboard } from "lucide-react";

interface KeyboardHelpHUDProps {
  isOpen: boolean;
  onClose: () => void;
}

interface ShortcutItem {
  keys: string[];
  description: string;
}

const SHORTCUTS: { category: string; items: ShortcutItem[] }[] = [
  {
    category: "Playback & Navigation",
    items: [
      { keys: ["Space", "K"], description: "Play / Pause" },
      { keys: ["←", "J"], description: "Rewind 10 seconds" },
      { keys: ["→", "L"], description: "Forward 10 seconds" },
      { keys: ["F"], description: "Toggle fullscreen" },
    ],
  },
  {
    category: "Audio & Captions",
    items: [
      { keys: ["↑"], description: "Increase volume 10%" },
      { keys: ["↓"], description: "Decrease volume 10%" },
      { keys: ["M"], description: "Mute / Unmute audio" },
      { keys: ["C"], description: "Toggle subtitles on / off" },
    ],
  },
  {
    category: "Information & Overlays",
    items: [
      { keys: ["."], description: "Stats for nerds overlay" },
      { keys: ["?"], description: "Show / hide keyboard shortcuts" },
      { keys: ["Esc"], description: "Close menu or exit fullscreen" },
    ],
  },
];

export function KeyboardHelpHUD({ isOpen, onClose }: KeyboardHelpHUDProps) {
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "?") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard Shortcuts"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-lg rounded-[16px] border border-[#262626] bg-[#141414] p-6 shadow-2xl transition-all duration-150 ease-out"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-[#262626]">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-[8px] bg-[#1C1C1C] border border-[#2E2E2E] text-white">
              <Keyboard className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-sans text-base font-semibold text-white tracking-tight">
                Keyboard Shortcuts
              </h2>
              <p className="font-sans text-xs text-[#8E8E8E]">
                Quick playback and stream navigation controls
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-[8px] border border-[#2C2C2C] bg-[#1A1A1A] text-[#8E8E8E] transition-colors duration-150 hover:border-[#383838] hover:bg-[#222222] hover:text-white"
            aria-label="Close keyboard shortcuts"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Categories */}
        <div className="mt-4 space-y-4 max-h-[60vh] overflow-y-auto custom-dark-scrollbar pr-1">
          {SHORTCUTS.map((section) => (
            <div key={section.category}>
              <h3 className="mb-2 font-sans text-[11px] font-semibold uppercase tracking-wider text-[#8E8E8E]">
                {section.category}
              </h3>
              <div className="space-y-1.5">
                {section.items.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between rounded-[8px] bg-[#1C1C1C]/60 px-3.5 py-2 border border-[#262626]/50"
                  >
                    <span className="font-sans text-xs text-[#D4D4D4]">
                      {item.description}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {item.keys.map((k, kIdx) => (
                        <kbd
                          key={kIdx}
                          className="min-w-6 rounded-[6px] border border-[#3A3A3A] bg-[#242424] px-2 py-0.5 text-center font-mono text-[11px] font-medium text-white shadow-sm"
                        >
                          {k}
                        </kbd>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        {/* Footer */}
        <div className="mt-5 pt-3 border-t border-[#262626] flex items-center justify-between text-[11px] font-sans text-[#8E8E8E]">
          <span>Press <kbd className="rounded-[4px] border border-[#3A3A3A] bg-[#242424] px-1.5 py-0.5 font-mono text-[10px] text-white">Esc</kbd> or <kbd className="rounded-[4px] border border-[#3A3A3A] bg-[#242424] px-1.5 py-0.5 font-mono text-[10px] text-white">?</kbd> to dismiss</span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-[8px] bg-white px-3.5 py-1 text-xs font-semibold text-black transition-colors hover:bg-neutral-200"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
