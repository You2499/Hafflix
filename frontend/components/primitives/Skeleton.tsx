"use client";

import type { CSSProperties } from "react";

/**
 * THE skeleton language — one primitive, one animation, entire app.
 * Flat tone (per-instance bg from the Hafflix surface scale), soft
 * 2px edge feather, and a single very faint opacity drift (1 → 0.93 over
 * 4.5s) so loading reads alive without ever pulsing, shimmering,
 * rippling or throbbing. Compositor thread only. Static planes
 * (.sr-skeleton, image tone bases) carry no motion at all.
 * Reduced-motion collapses to static via the global media rule.
 */
export function Skel({
  className = "",
  style,
}: {
  className?: string;
  style?: CSSProperties;
}) {
  return <div aria-hidden="true" className={`hx-skel ${className}`} style={style} />;
}

const TABLE_WIDTHS = [52, 34, 44, 28, 61, 25];

interface SkeletonTableProps {
  rows?: number;
  label?: string;
}

/** Table-shaped loader: header bar + N body rows, same 44px rhythm as real tables. */
export function SkeletonTable({ rows = 5, label = "Loading" }: SkeletonTableProps) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={label}
      className="overflow-hidden rounded-xl border border-[#222222] bg-[#181818]"
    >
      <p className="sr-only">{label}…</p>
      <div aria-hidden="true">
        <div className="flex h-9 items-center gap-4 border-b border-[#222222] px-4">
          {[30, 18, 24, 16].map((w, i) => (
            <Skel key={i} className="h-2.5 rounded bg-[#222222]" style={{ width: `${w}%` }} />
          ))}
        </div>
        {Array.from({ length: rows }).map((_, r) => (
          <div
            key={r}
            className="flex h-11 items-center gap-4 border-b border-[#1A1A1A] px-4 last:border-0"
          >
            {TABLE_WIDTHS.map((w, c) => (
              <Skel
                key={c}
                className="h-2.5 rounded bg-[#222222]"
                style={{ width: `${w * ((r % 3) + 2) / 4}%`, maxWidth: 220 }}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
