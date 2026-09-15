// frontend/lib/color-lerp.ts
import { AmbientPoint } from "@/types/cinema";

/**
 * Binary search to find the surrounding keyframe indices for a given timestamp.
 * Returns [p0, p1, factor] where factor in [0, 1].
 */
export function interpolateAmbientColor(
  points: AmbientPoint[],
  currentTime: number
): [number, number, number] {
  if (!points || points.length === 0) {
    return [0, 0, 0];
  }

  if (currentTime <= points[0].t) {
    return points[0].c;
  }

  const last = points[points.length - 1];
  if (currentTime >= last.t) {
    return last.c;
  }

  // Binary search for upper bound
  let low = 0;
  let high = points.length - 1;

  while (low <= high) {
    const mid = (low + high) >> 1;
    if (points[mid].t < currentTime) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  const idx1 = Math.min(low, points.length - 1);
  const idx0 = Math.max(0, idx1 - 1);

  const p0 = points[idx0];
  const p1 = points[idx1];

  const span = p1.t - p0.t;
  const factor = span > 0 ? Math.max(0, Math.min(1, (currentTime - p0.t) / span)) : 0;

  // Linear vector interpolation
  const r = Math.round(p0.c[0] + factor * (p1.c[0] - p0.c[0]));
  const g = Math.round(p0.c[1] + factor * (p1.c[1] - p0.c[1]));
  const b = Math.round(p0.c[2] + factor * (p1.c[2] - p0.c[2]));

  return [r, g, b];
}

export function rgbToCss(c: [number, number, number], alpha: number = 1.0): string {
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${alpha})`;
}
