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
    // Same-origin art goes through the optimizer at thumbnail width: same
    // pixels for averaging at ~1KB. Anything else loads raw. Either way a
    // failure retries once with the raw file before giving up.
    const optimized =
      src.startsWith("/") && !src.startsWith("//")
        ? `/_next/image?url=${encodeURIComponent(src)}&w=64&q=75`
        : null;
    let retriedRaw = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    (img as HTMLImageElement & { fetchPriority?: string }).fetchPriority = "low";
    img.onload = () => {
      try {
        const cw = 32;
        const ch = 32;
        const canvas = document.createElement("canvas");
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx || !img.naturalWidth || !img.naturalHeight) return;
        ctx.drawImage(
          img,
          0,
          img.naturalHeight * 0.25,
          img.naturalWidth,
          img.naturalHeight * 0.75,
          0,
          0,
          cw,
          ch,
        );
        const data = ctx.getImageData(0, 0, cw, ch).data;
        let r = 0;
        let g = 0;
        let b = 0;
        let n = 0;
        // Most chromatic well-exposed pixel steers the mix away from mud.
        let vivid: [number, number, number] | null = null;
        let vividScore = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 128) continue;
          const pr = data[i];
          const pg = data[i + 1];
          const pb = data[i + 2];
          r += pr;
          g += pg;
          b += pb;
          n += 1;
          const chroma = Math.max(pr, pg, pb) - Math.min(pr, pg, pb);
          const peak = Math.max(pr, pg, pb);
          if (chroma > vividScore && peak > 60 && peak < 230) {
            vividScore = chroma;
            vivid = [pr, pg, pb];
          }
        }
        if (n === 0) return;
        const avg: [number, number, number] = [
          Math.round(r / n),
          Math.round(g / n),
          Math.round(b / n),
        ];
        const base: [number, number, number] = vivid
          ? [
              Math.round(avg[0] * 0.35 + vivid[0] * 0.65),
              Math.round(avg[1] * 0.35 + vivid[1] * 0.65),
              Math.round(avg[2] * 0.35 + vivid[2] * 0.65),
            ]
          : avg;
        const [h, s, l] = toHsl(base[0], base[1], base[2]);
        // Unmuted: steer hard toward the most chromatic pixel and lift
        // saturation well past neutral, with a gentle lightness floor so
        // the wash reads as color, never mud.
        const [fr, fg, fb] = fromHsl(
          h,
          Math.min(1, s * 1.6),
          Math.min(0.62, l * 1.08 + 0.03),
        );
        const color = `rgb(${fr}, ${fg}, ${fb})`;
        cache.set(src, color);
        if (!cancelled) setTint(color);
      } catch {
        // Tainted canvas (no CORS) — keep the flat fallback.
      }
    };
    img.onerror = () => {
      // Optimizer miss (unconfigured host, svg, …) — one retry raw.
      // Unreadable art keeps the flat fallback.
      if (!retriedRaw && img.src !== src) {
        retriedRaw = true;
        img.src = src;
        return;
      }
    };
    img.src = optimized ?? src;
    return () => {
      cancelled = true;
    };
  }, [src]);

  return tint;
}
