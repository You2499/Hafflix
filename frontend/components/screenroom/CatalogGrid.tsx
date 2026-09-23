"use client";

import React from "react";
import type { LibraryAsset } from "@/types/v3";
import { PosterCard } from "./PosterCard";
import { TileSkeleton } from "./primitives/TileSkeleton";

interface CatalogGridProps {
  assets: LibraryAsset[];
  isLoading: boolean;
  onOpenDetails: (asset: LibraryAsset) => void;
  onPlay: (asset: LibraryAsset) => void;
  playingId: string | null;
}

export function CatalogGrid({
  assets,
  isLoading,
  onOpenDetails,
  onPlay,
  playingId,
}: CatalogGridProps) {
  if (isLoading) {
    return (
      <div className="grid grid-cols-1 gap-x-5 gap-y-9 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-hidden="true">
        {Array.from({ length: 6 }).map((_, i) => (
          <TileSkeleton key={i} layout="wide" />
        ))}
      </div>
    );
  }
  return (
    <div className="grid grid-cols-1 gap-x-5 gap-y-9 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {assets.map((asset, index) => (
        <PosterCard
          key={asset.id}
          asset={asset}
          onOpenDetails={onOpenDetails}
          onPlay={onPlay}
          playingId={playingId}
          eager={index === 0}
        />
      ))}
    </div>
  );
}
