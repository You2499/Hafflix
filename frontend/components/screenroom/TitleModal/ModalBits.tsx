"use client";

import React from "react";
import { X } from "lucide-react";

export function ModalChip({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded border border-[#333333] px-1.5 py-px font-sans text-[11px] font-semibold tracking-wide text-white/80">
      {children}
    </span>
  );
}

export function FactRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <p className="text-[13px] leading-relaxed">
      <span className="text-[#888888]">{label}: </span>
      <span className="text-[#D4D4D4]">{children}</span>
    </p>
  );
}

export function ModalClose({ label, onClose }: { label: string; onClose: () => void }) {
  return (
    <button
      type="button"
      onClick={onClose}
      aria-label={label}
      className="sr-focusable absolute right-4 top-4 z-30 flex h-8 w-8 items-center justify-center rounded-[8px] border border-white/10 bg-black/60 text-white transition-colors duration-150 ease-out hover:bg-white hover:text-black"
    >
      <X className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  );
}

/** Static loading blocks. No animation by design. */
export function StaticBlock({ className }: { className: string }) {
  return <div aria-hidden="true" className={`bg-[#222222] ${className}`} />;
}
