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
  rot?: number | null;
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
  const rot =
    typeof display?.rot === "number" && Number.isFinite(display.rot)
      ? Math.min(180, Math.max(-180, display.rot))
      : 0;
  const transforms: string[] = [];
  if (s !== 1) transforms.push(`scale(${s})`);
  if (rot !== 0) transforms.push(`rotate(${rot}deg)`);
  return {
    left: `${x}%`,
    bottom: `${y}%`,
    width: `${w}%`,
    transform: transforms.length > 0 ? transforms.join(" ") : undefined,
    transformOrigin: "bottom center",
  };
}

/**
 * Route a title-treatment PNG through the Next image optimizer so cards
 * serve a ~384w WebP (~15–30 KB) instead of the raw 1130px PNG (~500 KB).
 * Same pattern as CinematicBackdrop's poster optimizer: identical visual
 * at card sizes (118–213 px display, 384w covers DPR 2), alpha preserved
 * (PNG → WebP keeps transparency), versioned `?v=mtime` busts the cache.
 * Non-/media URLs (blobs, data:) pass through untouched. Hero/modal
 * surfaces pass w=640 (≈480 px display × DPR).
 */
export function optimizedTreatment(url: string | null | undefined, width = 384): string | null {
  if (!url) return null;
  let cleanUrl = url;
  if (cleanUrl.startsWith("/api/v3/assets/")) {
    const match = cleanUrl.match(/\/api\/v3\/assets\/([^/?#]+)\/title-treatment/);
    if (match) {
      cleanUrl = `/media/${match[1]}/title-treatment.png`;
    }
  }
  if (!cleanUrl.startsWith("/media/")) return cleanUrl;
  return `/_next/image?url=${encodeURIComponent(cleanUrl)}&w=${width}&q=75`;
}
