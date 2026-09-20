"use client";

import React, { memo, useState } from "react";
import { ArrowDownWideNarrow, Check } from "lucide-react";
import type { GuideFilter, GuideSort } from "@/lib/catalog-selectors";

interface CatalogControlsProps {
  sort: GuideSort;
  onSortChange: (sort: GuideSort) => void;
  resultCount: number | null;
}

const SORTS: Array<{ id: GuideSort; label: string }> = [
  { id: "recent", label: "Recently added" },
  { id: "title", label: "A–Z" },
  { id: "duration", label: "Longest first" },
];

/** Sort + count only. No filter chips. */
export const CatalogControls: React.FC<CatalogControlsProps> = memo(function CatalogControls({
  sort,
  onSortChange,
  resultCount,
}) {
  const [sortOpen, setSortOpen] = useState(false);
  const activeSort = SORTS.find((s) => s.id === sort) ?? SORTS[0];

  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        {resultCount != null ? (
          <p className="font-mono text-[13px] tabular-nums text-white/45" role="status">
            {resultCount} {resultCount === 1 ? "title" : "titles"}
          </p>
        ) : (
          <span />
        )}
        <div className="relative">
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={sortOpen}
            aria-label={`Sort titles, current: ${activeSort.label}`}
            onClick={() => setSortOpen((v) => !v)}
            onBlur={(e) => {
              if (!e.currentTarget.parentElement?.contains(e.relatedTarget as Node)) setSortOpen(false);
            }}
            className="sr-focusable flex h-9 items-center gap-2 rounded-lg px-2 text-[13px] font-medium text-white/70 transition hover:bg-white/[0.06] hover:text-white"
          >
            <ArrowDownWideNarrow className="h-4 w-4" aria-hidden="true" />
            {activeSort.label}
          </button>
          {sortOpen && (
            <div role="menu" aria-label="Sort options" className="absolute right-0 z-[55] mt-1 w-[200px] rounded-lg border border-white/10 bg-[#141417] p-1 shadow-[0_8px_24px_rgba(0,0,0,0.5)]">
              {SORTS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={sort === item.id}
                  onClick={() => {
                    onSortChange(item.id);
                    setSortOpen(false);
                  }}
                  className="sr-focusable flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-[13px] text-white/80 transition hover:bg-white/[0.06] hover:text-white"
                >
                  {item.label}
                  {sort === item.id && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});

export type { GuideFilter };
