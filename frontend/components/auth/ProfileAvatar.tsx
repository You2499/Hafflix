"use client";

import React from "react";

interface ProfileAvatarProps {
  name: string;
  size?: "sm" | "md" | "lg" | "xl";
  className?: string;
  hoverBorder?: boolean;
}

// Vibrant background color palettes matching Netflix's iconic profile avatars
const PALETTES = [
  { bg: "#E50914", gradient: "linear-gradient(135deg, #FF1E27 0%, #B80009 100%)", text: "#FFFFFF" }, // Crimson Red
  { bg: "#00A86B", gradient: "linear-gradient(135deg, #00C882 0%, #007A4D 100%)", text: "#FFFFFF" }, // Vibrant Green (Fox)
  { bg: "#F59E0B", gradient: "linear-gradient(135deg, #FBBF24 0%, #D97706 100%)", text: "#111827" }, // Warm Gold (Rhino)
  { bg: "#8B5CF6", gradient: "linear-gradient(135deg, #A78BFA 0%, #6D28D9 100%)", text: "#FFFFFF" }, // Royal Violet (Orangutan)
  { bg: "#EC4899", gradient: "linear-gradient(135deg, #F472B6 0%, #DB2777 100%)", text: "#FFFFFF" }, // Hot Pink (Bojack)
  { bg: "#06B6D4", gradient: "linear-gradient(135deg, #22D3EE 0%, #0891B2 100%)", text: "#FFFFFF" }, // Cyan Teal
  { bg: "#3B82F6", gradient: "linear-gradient(135deg, #60A5FA 0%, #1D4ED8 100%)", text: "#FFFFFF" }, // Blue
];

function hashName(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return Math.abs(hash);
}

export function getAvatarInitial(name: string): string {
  const trimmed = name.trim() || name;
  return trimmed.charAt(0).toUpperCase() || "?";
}

export function getAvatarPalette(name: string): { gradient: string; text: string } {
  const trimmed = (name.trim() || name).toLowerCase();
  return PALETTES[hashName(trimmed) % PALETTES.length];
}

export function ProfileAvatar({
  name,
  size = "md",
  className = "",
  hoverBorder = false,
}: ProfileAvatarProps) {
  const initial = getAvatarInitial(name);
  const palette = getAvatarPalette(name);

  const sizeClasses = {
    sm: "w-8 h-8 rounded-[4px] text-xs",
    md: "w-12 h-12 rounded-[6px] text-base",
    lg: "w-28 h-28 sm:w-36 sm:h-36 md:w-40 md:h-40 lg:w-44 lg:h-44 rounded-md text-3xl sm:text-4xl",
    xl: "w-36 h-36 sm:w-44 sm:h-44 md:w-48 md:h-48 rounded-md text-5xl",
  };

  const borderClass = hoverBorder
    ? "border-2 border-transparent group-hover:border-[#444] group-hover:scale-105 transition-all duration-200 ease-out"
    : "border border-[#262626]";

  return (
    <div
      className={`relative aspect-square shrink-0 overflow-hidden flex items-center justify-center font-bold tracking-tight select-none shadow-md ${sizeClasses[size]} ${borderClass} ${className}`}
      style={{
        background: palette.gradient,
        color: palette.text,
      }}
      aria-hidden="true"
    >
      <div className="flex h-full w-full items-center justify-center">
        <span className="font-sans font-semibold">{initial}</span>
      </div>
    </div>
  );
}
