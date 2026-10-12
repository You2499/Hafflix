"use client";

import React from "react";
import { icons as lucideIcons, Sparkles, type LucideIcon } from "lucide-react";
import type { DropdownOption } from "@/components/primitives/Dropdown";

/**
 * Single source of truth for spotlight chip icons.
 *
 * Gemini may return ANY valid Lucide icon name (prompt allows the curated
 * list first, then any real Lucide name when nothing fits). This module
 * resolves arbitrary names against lucide-react's full `icons` registry
 * (1,800+ icons) instead of a hardcoded switch, so backend output can never
 * arrive at an icon the UI cannot render. Unknown names fall back to Sparkles.
 */

const ALIASES: Record<string, string> = {
  users: "user",
  fire: "flame",
  lightning: "zap",
  swords: "sword",
  sparkle: "sparkles",
};

const TINTS: Record<string, string> = {
  user: "text-zinc-300",
  clapperboard: "text-amber-400",
  video: "text-sky-400",
  compass: "text-teal-400",
  mountain: "text-teal-300",
  trophy: "text-amber-400",
  flame: "text-orange-400",
  zap: "text-yellow-400",
  shield: "text-emerald-400",
  sword: "text-rose-400",
  popcorn: "text-amber-300",
  car: "text-cyan-400",
  star: "text-yellow-300",
  heart: "text-rose-400",
  film: "text-zinc-300",
  sparkles: "text-amber-300",
};

const DEFAULT_TINT = "text-amber-300";

function toPascalCase(name: string): string {
  return name
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join("");
}

/** Resolve any icon name to a Lucide component. Null when it doesn't exist. */
export function resolveChipIconComponent(name: string): LucideIcon | null {
  const raw = (name || "").trim().toLowerCase();
  if (!raw) return null;
  const aliased = ALIASES[raw] ?? raw;
  const component =
    (lucideIcons as Record<string, LucideIcon | undefined>)[toPascalCase(aliased)] ??
    (lucideIcons as Record<string, LucideIcon | undefined>)[toPascalCase(raw)];
  return component ?? null;
}

/** Canonical tint for curated icons; newcomers get the default gold. */
export function chipIconTint(name: string): string {
  const raw = (name || "").trim().toLowerCase();
  return TINTS[ALIASES[raw] ?? raw] ?? DEFAULT_TINT;
}

export function renderChipIcon(name: string, className = "h-3.5 w-3.5 shrink-0") {
  const Component = resolveChipIconComponent(name) ?? Sparkles;
  return <Component className={`${className} ${chipIconTint(name)}`} aria-hidden="true" />;
}

export interface ChipIconChoice {
  value: string;
  label: string;
}

/** Curated dropdown base. Extended at runtime with any icon names the
 *  backend actually returns (see chipIconOptions), so the dropdown is never
 *  smaller than the live catalog's vocabulary. */
export const CHIP_ICON_BASE: ChipIconChoice[] = [
  { value: "user", label: "Star / Cast" },
  { value: "clapperboard", label: "Director" },
  { value: "video", label: "Cinema / Camera" },
  { value: "compass", label: "Expedition / True Story" },
  { value: "mountain", label: "Summit / Adventure" },
  { value: "trophy", label: "Achievement / Award" },
  { value: "flame", label: "Intense / Action" },
  { value: "shield", label: "Hero / Sci-Fi" },
  { value: "sword", label: "Conflict / Epic" },
  { value: "zap", label: "Adrenaline / Fast" },
  { value: "popcorn", label: "Blockbuster" },
  { value: "car", label: "Chase / Speed" },
  { value: "star", label: "Classic / Spotlight" },
  { value: "film", label: "Film / Mood" },
  { value: "sparkles", label: "Highlight" },
];

function titleCaseIcon(value: string): string {
  return value
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

/**
 * Build dropdown options: curated base plus any extra icon names observed in
 * live data (suggestions, current chips) that resolve to real Lucide icons.
 * Unresolvable names are dropped — they render as Sparkles elsewhere.
 */
export function chipIconOptions(extraNames: string[] = []): DropdownOption[] {
  const seen = new Set(CHIP_ICON_BASE.map((b) => b.value));
  const extras: ChipIconChoice[] = [];
  for (const raw of extraNames) {
    const value = (raw || "").trim().toLowerCase();
    if (!value || seen.has(value)) continue;
    if (!resolveChipIconComponent(value)) continue;
    seen.add(value);
    extras.push({ value, label: titleCaseIcon(value) });
  }
  return [...CHIP_ICON_BASE, ...extras].map((choice) => ({
    value: choice.value,
    label: choice.label,
    icon: renderChipIcon(choice.value, "h-4 w-4"),
  }));
}
