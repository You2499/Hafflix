import type { MediaFamily } from "@/types/v3";

/**
 * Bandwidth-driven cross-family switching decisions (pure, unit-tested).
 *
 * hls.js ABR only adapts WITHIN one codec family — it can never step from
 * HEVC-1080p down to H.264-720p no matter how bad the network gets. This
 * decides when the player should tear down and re-attach a cheaper or
 * richer family at the saved playhead instead.
 *
 * Inputs are all measured, never assumed: per-family floor/ceiling come
 * from parsed manifests (AVERAGE-BANDWIDTH), throughput from segment
 * measurements, streaks counted by the caller on its tick.
 */
export const BANDWIDTH_SWITCH_LOW_STREAK = 3;
export const BANDWIDTH_SWITCH_HIGH_STREAK = 3;
export const DOWN_SWITCH_MARGIN = 0.9;
export const UP_SWITCH_HEADROOM = 1.4;

export interface FamilySwitchInput {
  /** Currently attached family. */
  current: MediaFamily | null;
  /** Available families, rich → cheap (FAMILY_PREFERENCE filtered). */
  orderedAvailable: readonly MediaFamily[];
  /** Min average bitrate per family (its floor rung cost). */
  floors: ReadonlyMap<MediaFamily, number>;
  /** Max average bitrate per family (its ceiling rung cost). */
  ceilings: ReadonlyMap<MediaFamily, number>;
  /** Sustained measured throughput, bps. Null = unknown, never switch. */
  throughputBps: number | null;
  /** Consecutive ticks below the current floor (× margin). */
  lowStreak: number;
  /** Consecutive ticks above a richer ceiling (× headroom). */
  highStreak: number;
}

export function decideFamilySwitch(input: FamilySwitchInput): MediaFamily | null {
  const {
    current,
    orderedAvailable,
    floors,
    ceilings,
    throughputBps,
    lowStreak,
    highStreak,
  } = input;
  if (current == null) return null;
  if (throughputBps == null || !Number.isFinite(throughputBps) || throughputBps <= 0) {
    return null;
  }
  const idx = orderedAvailable.indexOf(current);
  if (idx < 0) return null;

  // Step DOWN: sustained throughput can't afford this family's floor.
  const floor = floors.get(current) ?? null;
  if (
    floor != null &&
    floor > 0 &&
    throughputBps < floor * DOWN_SWITCH_MARGIN &&
    lowStreak >= BANDWIDTH_SWITCH_LOW_STREAK &&
    idx + 1 < orderedAvailable.length
  ) {
    return orderedAvailable[idx + 1];
  }

  // Step UP: sustained headroom above a richer family's ceiling.
  // Only one step per decision; the next tick re-evaluates from there.
  if (idx > 0 && highStreak >= BANDWIDTH_SWITCH_HIGH_STREAK) {
    const richer = orderedAvailable[idx - 1];
    const ceiling = ceilings.get(richer) ?? null;
    if (
      ceiling != null &&
      ceiling > 0 &&
      throughputBps > ceiling * UP_SWITCH_HEADROOM
    ) {
      return richer;
    }
  }

  return null;
}
