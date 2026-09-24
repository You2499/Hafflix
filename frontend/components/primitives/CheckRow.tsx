"use client";

import React from "react";
import { Check } from "lucide-react";

interface CheckRowProps {
  checked: boolean;
  onToggle: () => void;
  title: string;
  desc?: string;
  disabled?: boolean;
}

/** Custom checkbox row. No native input chrome anywhere. */
export function CheckRow({ checked, onToggle, title, desc, disabled = false }: CheckRowProps) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      onClick={onToggle}
      className="sr-focusable flex w-full cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-left transition-colors duration-150 ease-out hover:bg-[#222222] disabled:opacity-40"
    >
      <span
        aria-hidden="true"
        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors duration-150 ease-out ${
          checked ? "border-white bg-white" : "border-[#333333] bg-[#000000]"
        }`}
      >
        {checked && <Check className="h-3 w-3 text-black" strokeWidth={3} aria-hidden="true" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-sans text-[13px] font-semibold text-white">{title}</span>
        {desc && <span className="block font-sans text-[11px] text-[#888888]">{desc}</span>}
      </span>
    </button>
  );
}
