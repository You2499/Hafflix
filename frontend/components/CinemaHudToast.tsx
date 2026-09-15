// frontend/components/CinemaHudToast.tsx
"use client";

import React from "react";
import { cn } from "@/lib/utils";

export interface HudToastState {
  id: number;
  label: string;
  sublabel?: string;
}

interface CinemaHudToastProps {
  toast: HudToastState | null;
  className?: string;
}

export const CinemaHudToast: React.FC<CinemaHudToastProps> = ({
  toast,
  className = "",
}) => {
  if (!toast) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "absolute top-6 right-6 z-50 px-3.5 py-1.5 rounded-lg bg-zinc-900/90 border border-zinc-800 text-xs font-mono text-zinc-200 shadow-xl pointer-events-none animate-in fade-in zoom-in-95 duration-150",
        className
      )}
    >
      <span className="font-semibold text-white">{toast.label}</span>
      {toast.sublabel && (
        <span className="ml-2 text-zinc-400 font-normal">
          {toast.sublabel}
        </span>
      )}
    </div>
  );
};
