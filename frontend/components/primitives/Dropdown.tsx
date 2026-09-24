"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export interface DropdownOption {
  value: string;
  label: string;
  hint?: string;
}

interface DropdownProps {
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
  placeholder?: string;
  disabled?: boolean;
}

/** Custom listbox dropdown. No native select chrome anywhere. */
export function Dropdown({
  value,
  options,
  onChange,
  ariaLabel,
  placeholder = "Select…",
  disabled = false,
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
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-activedescendant={open && active >= 0 ? `${id}-opt-${active}` : undefined}
        onClick={() => (open ? close(false) : setOpen(true))}
        className="sr-focusable flex h-10 w-full items-center gap-2 rounded-md border border-[#333333] bg-[#000000] px-3 text-left font-sans text-[13px] text-white transition-colors duration-150 ease-out hover:border-[#333333] disabled:opacity-40"
      >
        <span className="min-w-0 flex-1 truncate">
          {selected ? (
            selected.label
          ) : (
            <span className="text-[#666666]">{placeholder}</span>
          )}
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 text-[#888888]" aria-hidden="true" />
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
            className="absolute inset-x-0 top-full z-50 mt-1.5 max-h-64 overflow-y-auto rounded-xl border border-[#333333] bg-[#2A2A2A] p-1.5"
          >
            {options.length === 0 && (
              <p className="px-3 py-2 font-sans text-[13px] text-[#888888]">No options.</p>
            )}
            {options.map((o, i) => {
              const sel = o.value === value;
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
                  className={`flex w-full items-center gap-2 rounded-md px-3 py-2 text-left font-sans text-[13px] transition-colors duration-150 ease-out ${
                    sel
                      ? "bg-white font-semibold text-black"
                      : "text-[#D4D4D4] hover:bg-white/10 hover:text-white"
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate">{o.label}</span>
                  {o.hint && (
                    <span className={`tnum shrink-0 text-[11px] ${sel ? "text-black/60" : "text-[#888888]"}`}>
                      {o.hint}
                    </span>
                  )}
                  {sel && <Check className="h-4 w-4 shrink-0" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
