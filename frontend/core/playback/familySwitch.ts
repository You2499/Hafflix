import type { MediaFamily } from "@/types/v3";

/**
 * Buffer-only cross-family switching decisions (pure, unit-tested).
 *
 * hls.js ABR only adapts WITHIN one codec family — it can never step from
 * HEVC-1080p down to H.264-720p no matter how bad things get. This decides
 * when the player should tear down and re-attach a cheaper or richer
 * family at the saved playhead instead.
 *
 * Deliberately buffer-only: no throughput readings, no streaks. Throughput
 * on tunnel links lies (buffered bursts, inflated TTFB, estimator
 * disagreement); the forward buffer is ground truth — thin means step
 * down now, fat means room to step up. A dead zone between the gates
 * stops flapping. Expensive re-attaches stay rate-limited by the caller's
 * cooldown + lifetime budget.
 */
export const DOWN_BUFFER_S = 12;
export const DOWN_EMERGENCY_BUFFER_S = 4;
export const UP_BUFFER_S = 16;

export interface FamilySwitchInput {
  /** Currently attached family. */
  current: MediaFamily | null;
  /** Available families, rich → cheap (FAMILY_PREFERENCE filtered). */
  orderedAvailable: readonly MediaFamily[];
  /** Seconds of playable video ahead of the playhead. Null = unknown. */
  forwardBufferS?: number | null;
}

export function decideFamilySwitch(input: FamilySwitchInput): MediaFamily | null {
  const { current, orderedAvailable, forwardBufferS = null } = input;
  if (current == null || orderedAvailable.length <= 1) return null;
  if (forwardBufferS == null || !Number.isFinite(forwardBufferS)) return null;
  const idx = orderedAvailable.indexOf(current);
  if (idx < 0) return null;

  // Thin buffer: step one rung cheaper immediately (emergency or not —
  // there is no cheaper signal than an emptying buffer).
  if (forwardBufferS < DOWN_BUFFER_S) {
    return idx + 1 < orderedAvailable.length ? orderedAvailable[idx + 1] : null;
  }
  // Fat buffer: room to step one rung richer.
  if (forwardBufferS > UP_BUFFER_S) {
    return idx > 0 ? orderedAvailable[idx - 1] : null;
  }
  // Dead zone: hold. No flap.
  return null;
}
