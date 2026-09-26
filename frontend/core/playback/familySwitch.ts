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
// Forward-buffer gates: cross-family re-attach is expensive (teardown +
// playhead restore), so throughput alone must not trigger it. Same numbers
// as the within-family guard: healthy buffer vetoes a down-switch, thin
// buffer vetoes an up-switch, starved buffer forces an emergency down.
export const DOWN_BUFFER_REQUIRE_S = 12;
export const DOWN_EMERGENCY_BUFFER_S = 4;
export const UP_MIN_BUFFER_S = 12;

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
  /** Seconds of playable video ahead of the playhead. Null = unknown. */
  forwardBufferS?: number | null;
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
    forwardBufferS = null,
  } = input;
  if (current == null) return null;
  if (throughputBps == null || !Number.isFinite(throughputBps) || throughputBps <= 0) {
    return null;
  }
  const idx = orderedAvailable.indexOf(current);
  if (idx < 0) return null;

  // Step DOWN: sustained throughput can't afford this family's floor
  // AND the buffer confirms it (healthy buffer vetoes an expensive
  // re-attach). Emergency: starved buffer + unaffordable floor switches
  // immediately without waiting for the streak.
  const floor = floors.get(current) ?? null;
  const floorUnaffordable =
    floor != null &&
    floor > 0 &&
    throughputBps < floor * DOWN_SWITCH_MARGIN;
  if (floorUnaffordable && idx + 1 < orderedAvailable.length) {
    if (
      forwardBufferS != null &&
      forwardBufferS < DOWN_EMERGENCY_BUFFER_S
    ) {
      return orderedAvailable[idx + 1];
    }
    const bufferConfirms =
      forwardBufferS == null || forwardBufferS < DOWN_BUFFER_REQUIRE_S;
    if (bufferConfirms && lowStreak >= BANDWIDTH_SWITCH_LOW_STREAK) {
      return orderedAvailable[idx + 1];
    }
  }

  // Step UP: sustained headroom above a richer family's ceiling AND a
  // healthy buffer (thin buffer vetoes an expensive upscale that would
  // stall right after the switch). Only one step per decision.
  if (idx > 0 && highStreak >= BANDWIDTH_SWITCH_HIGH_STREAK) {
    const richer = orderedAvailable[idx - 1];
    const ceiling = ceilings.get(richer) ?? null;
    if (
      ceiling != null &&
      ceiling > 0 &&
      throughputBps > ceiling * UP_SWITCH_HEADROOM &&
      forwardBufferS != null &&
      forwardBufferS >= UP_MIN_BUFFER_S
    ) {
      return richer;
    }
  }

  return null;
}
