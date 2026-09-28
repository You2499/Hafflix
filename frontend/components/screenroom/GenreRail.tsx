"use client";

import React from "react";
import type { LibraryAsset } from "@/types/v3";
import type { GenreRow } from "@/lib/catalog-selectors";
import { RailShell } from "./RailShell";
import { PosterCard } from "./PosterCard";
import { TileSkeleton } from "./primitives/TileSkeleton";
import { Skel } from "@/components/primitives/Skeleton";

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
        <div key={asset.id} className="w-[220px] sm:w-[250px] md:w-[270px] lg:w-[280px] shrink-0 snap-start">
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

/** Homepage rows: one horizontal rail per TMDB genre with count badge and condensed rhythm. */
export function GenreRails({
  rows,
  isLoading,
  onOpenDetails,
  onPlay,
  playingId,
}: GenreRailsProps) {
  if (isLoading) {
    return (
      <section className="mt-5 sm:mt-6 md:mt-7 space-y-5 sm:space-y-6 md:space-y-7" aria-busy="true" aria-label="Loading titles">
        <p role="status" className="sr-only">
          Loading titles
        </p>
        {Array.from({ length: 2 }).map((_, rowIndex) => (
          <div key={rowIndex}>
            <div className="px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14" aria-hidden="true">
              <Skel className="h-6 w-36 rounded-md bg-[#1C1C1C] border border-[#262626]" />
            </div>
            <div className="px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14 mt-3.5 sm:mt-4" aria-hidden="true">
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-3.5">
                <div><TileSkeleton layout="wide" /></div>
                <div><TileSkeleton layout="wide" /></div>
                <div className="hidden sm:block"><TileSkeleton layout="wide" /></div>
                <div className="hidden md:block"><TileSkeleton layout="wide" /></div>
                <div className="hidden xl:block"><TileSkeleton layout="wide" /></div>
              </div>
            </div>
          </div>
        ))}
      </section>
    );
  }

  if (rows.length === 0) return null;

  return (
    <>
      {rows.map((row) => (
        <RailShell
          key={row.genre}
          title={row.genre}
          className="mt-5 sm:mt-6 md:mt-7"
        >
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
