"use client";

import { useEffect, useState } from "react";

const cache = new Map<string, string>();

function toHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return [h, s, l];
}

function fromHsl(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue = (p: number, q: number, t: number): number => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue(p, q, h + 1 / 3) * 255),
    Math.round(hue(p, q, h) * 255),
    Math.round(hue(p, q, h - 1 / 3) * 255),
  ];
}

export function getCachedTint(src: string): string | null {
  return cache.get(src) ?? null;
}

export function setCachedTint(src: string, color: string): void {
  cache.set(src, color);
}

export function extractTintFromImage(img: HTMLImageElement): string | null {
  try {
    const cw = 48;
    const ch = 48;
    const canvas = document.createElement("canvas");
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx || !img.naturalWidth || !img.naturalHeight) return null;

    // Draw the whole poster artwork to sample its authentic atmospheric palette
    ctx.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight, 0, 0, cw, ch);
    const data = ctx.getImageData(0, 0, cw, ch).data;

    // Bucket pixels into 12 hue clusters (30° intervals across the color wheel)
    const buckets: { r: number; g: number; b: number; s: number; l: number }[][] = Array.from(
      { length: 12 },
      () => []
    );

    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      const pr = data[i];
      const pg = data[i + 1];
      const pb = data[i + 2];
      const [h, s, l] = toHsl(pr, pg, pb);

      // Focus on pixels with noticeable chroma, filtering out pure dark shadows and blown whites
      if (s > 0.10 && l > 0.12 && l < 0.88) {
        const bIdx = Math.floor(h * 12) % 12;
        buckets[bIdx].push({ r: pr, g: pg, b: pb, s, l });
      }
    }

    let bestBucket: { r: number; g: number; b: number; s: number; l: number }[] | null = null;
    let bestScore = -1;

    for (let b = 0; b < 12; b++) {
      const list = buckets[b];
      if (list.length === 0) continue;
      const avgS = list.reduce((acc, p) => acc + p.s, 0) / list.length;
      // Frequency times saturation weighting selects the poster's signature vivid theme
      const score = list.length * Math.pow(avgS, 1.25);
      if (score > bestScore) {
        bestScore = score;
        bestBucket = list;
      }
    }

    if (!bestBucket || bestBucket.length === 0) return null;

    const rAvg = Math.round(bestBucket.reduce((acc, p) => acc + p.r, 0) / bestBucket.length);
    const gAvg = Math.round(bestBucket.reduce((acc, p) => acc + p.g, 0) / bestBucket.length);
    const bAvg = Math.round(bestBucket.reduce((acc, p) => acc + p.b, 0) / bestBucket.length);

    const [h, s, l] = toHsl(rAvg, gAvg, bAvg);
    // Harmonize for ambient luminous glow: lift saturation for vibrancy, keep lightness balanced
    const [fr, fg, fb] = fromHsl(
      h,
      Math.min(0.90, Math.max(0.40, s * 1.8)),
      Math.min(0.55, Math.max(0.38, l))
    );
    return `rgb(${fr}, ${fg}, ${fb})`;
  } catch {
    return null;
  }
}

export function fetchAdaptiveTint(src: string): Promise<string | null> {
  const hit = cache.get(src);
  if (hit) return Promise.resolve(hit);

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    (img as HTMLImageElement & { fetchPriority?: string }).fetchPriority = "low";
    img.onload = () => {
      const color = extractTintFromImage(img);
      if (color) cache.set(src, color);
      resolve(color);
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/**
 * Adaptive single-color tint sampled from the lower portion of an image —
 * the tones that melt into the page behind the billboard. Bottom-weighted
 * (lower 75% of the frame) so the wash continues the picture's base rather
 * than its sky, then pushed vibrant: the most chromatic pixel found steers
 * the mix and saturation is lifted, so the bloom carries the presence of
 * the profile-selector wash instead of photo-average mud. Samples a 64px
 * optimizer variant, not the multi-MB hero file — the tint resolves in a
 * single round trip, alongside the rails, instead of trailing the biggest
 * download on the page. Resolved via a taint-guarded canvas read; falls
 * back to null (page stays flat black) on CORS failure. Cached per src.
 */
export function useAdaptiveTint(src: string | null): string | null {
  const [tint, setTint] = useState<string | null>(() =>
    src ? (cache.get(src) ?? null) : null,
  );

  useEffect(() => {
    if (!src) {
      setTint(null);
      return;
    }
    const hit = cache.get(src);
    if (hit) {
      setTint(hit);
      return;
    }
    let cancelled = false;
    fetchAdaptiveTint(src).then((color) => {
      if (!cancelled && color) {
        setTint(color);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [src]);

  return tint;
}

/**
 * Reactively samples and caches distinct characteristic colors across an arbitrary list
 * of poster image URLs. Automatically adapts whenever movies are added, deleted, or reordered.
 */
export function useAdaptiveTints(srcList: string[]): string[] {
  const [tints, setTints] = useState<string[]>(() => {
    return srcList.map((s) => cache.get(s)).filter(Boolean) as string[];
  });

  const key = srcList.join("|");

  useEffect(() => {
    if (srcList.length === 0) {
      setTints([]);
      return;
    }

    let cancelled = false;

    // Immediate synchronous cache lookup
    const initialHits = srcList.map((s) => cache.get(s)).filter(Boolean) as string[];
    if (initialHits.length > 0) {
      setTints(initialHits);
    }

    // Resolve all poster tints in parallel
    Promise.all(srcList.map((s) => fetchAdaptiveTint(s))).then((results) => {
      if (!cancelled) {
        const valid = results.filter(Boolean) as string[];
        if (valid.length > 0) {
          setTints(valid);
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, [key]);

  return tints;
}
