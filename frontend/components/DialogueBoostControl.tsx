"use client";

import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  DialoguePresetId,
  DIALOGUE_PRESET_LIST,
  DIALOGUE_PRESETS,
} from "@/types/audio-presets";
import {
  SlidersHorizontal,
  Volume2,
  Check,
  ChevronUp,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface DialogueBoostControlProps {
  value: DialoguePresetId;
  onChange: (preset: DialoguePresetId) => void;
  className?: string;
}

export const DialogueBoostControl: React.FC<DialogueBoostControlProps> = ({
  value,
  onChange,
  className = "",
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const activeConfig = DIALOGUE_PRESETS[value] || DIALOGUE_PRESETS.off;

  // Close popover when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isOpen]);

  // Keyboard navigation support
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) {
        setIsOpen(false);
        return;
      }

      const ids: DialoguePresetId[] = ["off", "low", "medium", "high"];
      const currentIndex = ids.indexOf(value);

      if (e.key === "ArrowRight" || e.key === "ArrowDown") {
        e.preventDefault();
        const nextIndex = (currentIndex + 1) % ids.length;
        onChange(ids[nextIndex]);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault();
        const prevIndex = (currentIndex - 1 + ids.length) % ids.length;
        onChange(ids[prevIndex]);
      }
    },
    [isOpen, value, onChange]
  );

  return (
    <div
      ref={containerRef}
      className={cn("relative inline-flex items-center select-none", className)}
      onKeyDown={handleKeyDown}
    >
      {/* Trigger Button */}
      <button
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        className={cn(
          "flex items-center space-x-2 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors duration-150 backdrop-blur-md",
          value !== "off"
            ? "bg-zinc-800 text-white border-zinc-700 shadow-sm"
            : "bg-zinc-900/80 text-zinc-300 border-zinc-800 hover:text-white hover:bg-zinc-800"
        )}
        title="Dialogue Enhancement Matrix"
      >
        <SlidersHorizontal className="h-3.5 w-3.5 text-zinc-300" />
        <span className="hidden sm:inline">Dialogue</span>
        <span
          className={cn(
            "font-mono text-[11px] px-1.5 py-0.2 rounded",
            value !== "off"
              ? "bg-zinc-700 text-white font-semibold"
              : "bg-zinc-800 text-zinc-400"
          )}
        >
          {activeConfig.shortLabel} {value !== "off" && activeConfig.badge}
        </span>
        <ChevronUp
          className={cn(
            "h-3 w-3 text-zinc-400 transition-transform duration-150",
            isOpen ? "rotate-180" : ""
          )}
        />
      </button>

      {/* Floating Panel Popover */}
      {isOpen && (
        <div
          role="dialog"
          aria-label="Dialogue Enhancement Presets"
          className="absolute bottom-full mb-3 right-0 z-50 w-72 rounded-xl border border-zinc-800 bg-zinc-950/95 backdrop-blur-2xl shadow-2xl p-2.5 space-y-1.5 animate-fade-in"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-zinc-800/80">
            <div className="flex items-center space-x-2">
              <Volume2 className="h-3.5 w-3.5 text-zinc-400" />
              <span className="text-xs font-semibold text-zinc-200">
                Dialogue Boost
              </span>
            </div>
            <span className="text-[10px] font-mono text-zinc-400">
              Discrete Presets
            </span>
          </div>

          {/* Preset Options */}
          <div className="space-y-1 pt-1" role="radiogroup">
            {DIALOGUE_PRESET_LIST.map((preset) => {
              const isSelected = value === preset.id;
              return (
                <button
                  key={preset.id}
                  role="radio"
                  aria-checked={isSelected}
                  onClick={() => {
                    onChange(preset.id);
                    setIsOpen(false);
                  }}
                  className={cn(
                    "w-full text-left p-2 rounded-lg border transition-colors flex items-start space-x-2.5",
                    isSelected
                      ? "bg-zinc-850 bg-zinc-800 border-zinc-700 text-white shadow-xs"
                      : "bg-transparent border-transparent hover:bg-zinc-900 text-zinc-400 hover:text-zinc-200"
                  )}
                >
                  <div
                    className={cn(
                      "mt-0.5 p-0.5 rounded border transition-colors",
                      isSelected
                        ? "bg-white border-white text-zinc-950"
                        : "bg-zinc-900 border-zinc-700 text-transparent"
                    )}
                  >
                    <Check className="h-3 w-3 stroke-[3]" />
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold">
                        {preset.label}
                      </span>
                      <span className="text-[10px] font-mono text-zinc-400">
                        {preset.badge}
                      </span>
                    </div>
                    <p className="text-[11px] text-zinc-400 mt-0.5 leading-snug">
                      {preset.subDescription}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
