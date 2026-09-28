"use client";

import { useEffect, useState } from "react";

const cache = new Map<string, string>();

/**
 * Adaptive single-color tint sampled from the lower portion of an image —
 * the tones that melt into the page behind the billboard. Bottom-weighted
 * (lower 75% of the frame) so the wash continues the picture's base rather
 * than its sky. Resolved via a taint-guarded canvas read; falls back to
 * null (page stays flat black) on CORS failure. Cached per src.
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
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => {
      try {
        const w = 32;
        const h = 32;
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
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
          w,
          h,
        );
        const data = ctx.getImageData(0, 0, w, h).data;
        let r = 0;
        let g = 0;
        let b = 0;
        let n = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 128) continue;
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          n += 1;
        }
        if (n === 0) return;
        const color = `rgb(${Math.round(r / n)}, ${Math.round(g / n)}, ${Math.round(b / n)})`;
        cache.set(src, color);
        if (!cancelled) setTint(color);
      } catch {
        // Tainted canvas (no CORS) — keep the flat fallback.
      }
    };
    img.onerror = () => {
      // Unreadable art — keep the flat fallback.
    };
    img.src = src;
    return () => {
      cancelled = true;
    };
  }, [src]);

  return tint;
}
