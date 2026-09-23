import type { CSSProperties } from "react";

/** Overlay display scale tuned in the Metadata tab (1 = designed size). */
export function treatmentScale(asset: {
  titleTreatmentDisplay?: { scale: number } | null;
}): number {
  const raw = asset.titleTreatmentDisplay?.scale;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 1;
  return Math.min(1, Math.max(0.4, raw));
}

export interface TreatmentPlacement {
  x?: number | null;
  y?: number | null;
  w?: number | null;
  scale?: number | null;
}

export interface TreatmentSiteDefaults {
  /** Bottom offset % when the overlay doesn't override it. */
  y: number;
  /** Width % when the overlay doesn't override it. */
  w: number;
}

function clampNum(raw: number | null | undefined, min: number, max: number, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, raw));
}

/**
 * Absolute overlay geometry for a render site. Null overrides fall back
 * to the site's own defaults (x centers the resolved width). Negative x/y
 * bleed the logo off-card on purpose — every render surface clips
 * overflow, so layouts can't break.
 */
export function treatmentOverlayStyle(
  display: TreatmentPlacement | null | undefined,
  defaults: TreatmentSiteDefaults
): CSSProperties {
  const w = clampNum(display?.w, 10, 100, defaults.w);
  const x = clampNum(display?.x, -25, 100, (100 - w) / 2);
  const y = clampNum(display?.y, -25, 100, defaults.y);
  const s = treatmentScale({ titleTreatmentDisplay: display as { scale: number } | null });
  return {
    left: `${x}%`,
    bottom: `${y}%`,
    width: `${w}%`,
    transform: s !== 1 ? `scale(${s})` : undefined,
    transformOrigin: "bottom center",
  };
}
