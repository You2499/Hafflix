"use client";

import React from "react";
import type { LibraryAsset } from "@/types/v3";
import type { GenreRow } from "@/lib/catalog-selectors";
import { RailShell } from "./RailShell";
import { PosterCard } from "./PosterCard";
import { TileSkeleton } from "./primitives/TileSkeleton";

interface GenreRailsProps {
  rows: GenreRow[];
  isLoading: boolean;
  onOpenDetails: (asset: LibraryAsset) => void;
  onPlay: (asset: LibraryAsset) => void;
  playingId: string | null;
}

function RailTiles({
  assets,
  onOpenDetails,
  onPlay,
  playingId,
}: {
  assets: LibraryAsset[];
  onOpenDetails: (asset: LibraryAsset) => void;
  onPlay: (asset: LibraryAsset) => void;
  playingId: string | null;
}) {
  return (
    <>
      {assets.map((asset, index) => (
        <div key={asset.id} className="w-[280px] shrink-0 snap-start md:w-[320px]">
          <PosterCard
            asset={asset}
            onOpenDetails={onOpenDetails}
            onPlay={onPlay}
            playingId={playingId}
            eager={index === 0}
          />
        </div>
      ))}
    </>
  );
}

/** Homepage rows: one horizontal rail per TMDB genre. Titles without genre
 * metadata are intentionally hidden everywhere — admins add genres via
 * the TMDB wizard to earn a slot. */
export function GenreRails({
  rows,
  isLoading,
  onOpenDetails,
  onPlay,
  playingId,
}: GenreRailsProps) {
  if (isLoading) {
    // Skeleton rail: shimmer heading (never a "Loading…" text label) plus
    // art-only tiles in the exact geometry of the real rails, so content
    // swaps in with zero layout shift.
    return (
      <section className="mt-10" aria-busy="true" aria-label="Loading titles">
        <p role="status" className="sr-only">
          Loading titles
        </p>
        <div className="mx-auto max-w-[1440px] px-5 lg:px-16" aria-hidden="true">
          <div className="sr-skeleton h-[28px] w-44 rounded-lg" />
        </div>
        <div
          aria-hidden="true"
          className="mt-5 flex gap-3 overflow-hidden px-5 pb-1 lg:pl-[max(4rem,calc((100vw-1440px)/2+4rem))] lg:pr-16"
        >
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="w-[280px] shrink-0 md:w-[320px]">
              <TileSkeleton layout="wide" />
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (rows.length === 0) return null;

  return (
    <>
      {rows.map((row) => (
        <RailShell key={row.genre} title={row.genre} className="mt-10">
          <RailTiles
            assets={row.assets}
            onOpenDetails={onOpenDetails}
            onPlay={onPlay}
            playingId={playingId}
          />
        </RailShell>
      ))}
    </>
  );
}
