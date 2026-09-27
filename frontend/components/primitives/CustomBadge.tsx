"use client";

import React from "react";

export interface CustomBadgeProps {
  variant?: "crimson" | "amber" | "emerald" | "zinc" | "cyan";
  size?: "sm" | "md";
  children: React.ReactNode;
  className?: string;
}

export function CustomBadge({
  variant = "zinc",
  size = "sm",
  children,
  className = "",
}: CustomBadgeProps) {
  const variantStyles = {
    crimson: "bg-[#E60023]/15 text-[#FF4D6D] border-[#E60023]/30",
    amber: "bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/30",
    emerald: "bg-[#10B981]/15 text-[#34D399] border-[#10B981]/30",
    cyan: "bg-[#06B6D4]/15 text-[#38BDF8] border-[#06B6D4]/30",
    zinc: "bg-white/5 text-[#A3A3A3] border-white/10",
  };

  const sizeStyles = {
    sm: "px-2 py-0.5 text-[11px] font-medium tracking-wide",
    md: "px-2.5 py-1 text-xs font-semibold tracking-wider",
  };

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border font-sans uppercase transition-colors ${
        variantStyles[variant]
      } ${sizeStyles[size]} ${className}`}
    >
      {children}
    </span>
  );
}
