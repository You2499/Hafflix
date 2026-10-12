"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export interface DropdownOption {
  value: string;
  label: string;
  hint?: string;
  icon?: React.ReactNode;
}

interface DropdownProps {
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  /** While true the trigger renders a skeleton shimmer (same geometry as
   *  the loaded trigger — nothing hardcoded per option) and stays shut. */
  loading?: boolean;
}

/** Custom listbox dropdown. Sleek concentric curvature, zero boundary clipping. */
export function Dropdown({
  value,
  options,
  onChange,
  ariaLabel,
  placeholder = "Select…",
  disabled = false,
  className = "",
  loading = false,
}: DropdownProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const id = useId();
  const selected = options.find((o) => o.value === value) ?? null;

  useEffect(() => {
    if (!open) return;
    setActive(options.findIndex((o) => o.value === value));
  }, [open, options, value]);

  useEffect(() => {
    if (!open || active < 0) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-idx="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) btnRef.current?.focus();
  };

  const pick = (next: string) => {
    onChange(next);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      setOpen(true);
      return;
    }
    if (!open || options.length === 0) return;
    if (e.key === "Escape") {
      e.preventDefault();
      close(true);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => (a + 1) % options.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (a - 1 + options.length) % options.length);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const opt = options[active];
      if (opt) pick(opt.value);
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div className="relative" onKeyDown={onKeyDown}>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled || loading}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-busy={loading || undefined}
        aria-expanded={open}
        aria-activedescendant={open && active >= 0 ? `${id}-opt-${active}` : undefined}
        onClick={() => (open ? close(false) : setOpen(true))}
        className={`sr-focusable flex h-10 w-full items-center justify-between gap-2.5 rounded-[12px] border border-[#2A2A2A] bg-[#141414] px-3.5 text-left font-sans text-[13px] text-white transition-all duration-150 ease-out hover:border-[#3E3E3E] hover:bg-[#1A1A1A] disabled:opacity-40 shadow-sm ${className}`}
      >
        {loading ? (
          <span className="flex min-w-0 flex-1 animate-pulse items-center gap-2" aria-hidden="true">
            <span className="h-4 w-4 shrink-0 rounded-[5px] bg-[#2A2A2A]" />
            <span className="h-3.5 min-w-0 flex-1 rounded-[5px] bg-[#2A2A2A]" />
          </span>
        ) : (
          <span className="flex min-w-0 flex-1 items-center gap-2 truncate font-medium">
            {selected ? (
              <>
                {selected.icon && <span className="shrink-0">{selected.icon}</span>}
                <span className="truncate">{selected.label}</span>
              </>
            ) : (
              <span className="text-[#666666]">{placeholder}</span>
            )}
          </span>
        )}
        <span className="sr-only" role="status">
          {loading ? "Loading options" : ""}
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 transition-transform duration-200 ${
            open ? "rotate-180 text-white" : "text-[#888888]"
          }`}
          aria-hidden="true"
        />
      </button>
      {open && (
        <>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close options"
            onClick={() => close(false)}
            className="fixed inset-0 z-40 cursor-default"
          />
          <div
            ref={listRef}
            role="listbox"
            aria-label={ariaLabel}
            className="absolute right-0 top-full z-50 mt-1.5 max-h-72 w-full min-w-[220px] overflow-y-auto rounded-[14px] border border-[#2C2C2C] bg-[#141414] p-1.5 shadow-[0_20px_50px_rgba(0,0,0,0.95)] space-y-0.5"
          >
            {options.length === 0 && (
              <p className="px-3.5 py-2.5 font-sans text-[13px] text-[#888888]">No options.</p>
            )}
            {options.map((o, i) => {
              const sel = o.value === value;
              const isActive = active === i;
              return (
                <button
                  key={o.value}
                  id={`${id}-opt-${i}`}
                  data-idx={i}
                  type="button"
                  role="option"
                  aria-selected={sel}
                  onClick={() => pick(o.value)}
                  onMouseEnter={() => setActive(i)}
                  className={`flex w-full items-center justify-between gap-3 rounded-[8px] px-3.5 py-2.5 text-left font-sans text-[13px] transition-colors duration-150 ease-out ${
                    sel
                      ? isActive
                        ? "bg-[#282828] font-semibold text-white"
                        : "bg-[#222222] font-semibold text-white"
                      : isActive
                        ? "bg-[#1C1C1C] text-white"
                        : "text-[#A8A8A8] hover:bg-[#1C1C1C] hover:text-white"
                  }`}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2.5 truncate">
                    {o.icon && <span className="shrink-0">{o.icon}</span>}
                    <span className="truncate">{o.label}</span>
                  </span>
                  {o.hint && (
                    <span className={`tnum shrink-0 text-[11px] ${sel ? "text-white/70" : "text-[#777777]"}`}>
                      {o.hint}
                    </span>
                  )}
                  {sel && <Check className="h-4 w-4 shrink-0 text-white" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
