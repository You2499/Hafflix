"use client";

import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { getViewerId } from "@/core/playback/watchState";

/**
 * Realtime feature-flag subscription for viewers. Resolves through
 * `featureFlags.resolve` (per-profile override ?? global), so an admin
 * toggle in the Flags tab lands live — including mid-playback, no refresh.
 *
 * While loading (or pre-hydration) returns null so callers can hold a safe
 * default (gated UI stays off until the server confirms it is on).
 */
export function useFeatureFlags(keys?: string[]): Record<string, boolean> | null {
  let viewerId: string | null = null;
  try {
    viewerId = getViewerId();
  } catch {
    // SSR / no storage — stays null, query skips
  }
  const flags = useQuery(
    api.featureFlags.resolve,
    viewerId ? { userId: viewerId, keys } : "skip",
  );
  return flags ?? null;
}

/** Single-flag convenience over useFeatureFlags. */
export function useFeatureFlag(key: string, defaultValue = false): boolean {
  const flags = useFeatureFlags([key]);
  if (!flags) return defaultValue;
  return flags[key] ?? defaultValue;
}
