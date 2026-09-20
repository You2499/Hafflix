"use client";

import React from "react";
import type { LibraryAsset } from "@/types/v3";
import type { ContinueItem } from "@/hooks/useContinueWatching";
import { watchRemaining } from "@/lib/catalog-selectors";
import { RailShell } from "./RailShell";
import { ResumeCard } from "./ResumeCard";

interface ResumeRailProps {
  items: ContinueItem[];
  assetsById: Map<string, LibraryAsset>;
  onOpenDetails: (asset: LibraryAsset) => void;
  onPlay: (asset: LibraryAsset, resumeAt: number) => void;
  playingId: string | null;
  onRemove: (assetId: string) => void;
  onRestore: (item: ContinueItem) => void;
}

export function ResumeRail({ items, assetsById, onOpenDetails, onPlay, playingId, onRemove }: ResumeRailProps) {
  const cards = items.flatMap((item) => {
    const asset = assetsById.get(item.asset_id);
    if (!asset) return [];
    const fraction =
      item.duration_seconds > 0
        ? Math.max(0, Math.min(1, item.position_seconds / item.duration_seconds))
        : 0;
    return [{
      item,
      asset,
      fraction,
      percent: Math.round(fraction * 100),
      remaining: watchRemaining(item.position_seconds, item.duration_seconds),
      resumeAt: Math.max(0, Math.floor(item.position_seconds - 5)),
    }];
  });

  if (cards.length === 0) return null;

  return (
    <section aria-label="Continue watching" className="border-y border-white/[0.08] bg-[#0E0F13] py-6">
      <RailShell eyebrow="Resume" eyebrowTone="gilt" title="Continue watching" count={cards.length}>
        {cards.map(({ item, asset, fraction, percent, remaining, resumeAt }) => (
          <div key={item.asset_id} className="w-[280px] shrink-0 snap-start md:w-[320px]">
            <ResumeCard
              item={{ asset, fraction, percent, remaining, resumeAt }}
              onOpenDetails={onOpenDetails}
              onPlay={onPlay}
              playingId={playingId}
              onRemove={(assetId) => onRemove(assetId)}
            />
          </div>
        ))}
      </RailShell>
      <span className="sr-only" aria-live="polite">
        {cards.length} titles to continue
      </span>
    </section>
  );
}
