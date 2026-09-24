"use client";

import React from "react";
import type { LibraryAsset } from "@/types/v3";
import { viewerDuration } from "@/lib/catalog-selectors";
import { TitleArtwork } from "./TitleArtwork";
import { hrefForWatch, prewarmTitle } from "@/lib/watch-handoff";
import { ActionButton } from "./primitives/ActionButton";

interface SpotlightProps {
  asset: LibraryAsset;
  onOpenDetails: (asset: LibraryAsset) => void;
}

/** Single static curated feature. Flat panel veil, no gradients. */
export function Spotlight({ asset, onOpenDetails }: SpotlightProps) {
  const duration = viewerDuration(asset.durationSeconds);
  const meta = [
    asset.releaseYear ? String(asset.releaseYear) : null,
    duration,
    asset.quality?.resolution?.includes("2160") || asset.quality?.resolution?.includes("4K")
      ? "4K"
      : asset.quality?.resolution || null,
    asset.quality?.dolbyVision ? "Dolby Vision" : asset.quality?.hdr ? "HDR" : null,
    asset.quality?.audioLabel || null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <section aria-label={`Featured: ${asset.title}`} className="relative w-full overflow-hidden bg-[#0F0F0F]">
      <div className="absolute inset-0">
        <TitleArtwork src={asset.posterUrl} title={asset.title} layout="hero" eager />
      </div>
      <div className="relative z-10 mx-auto flex min-h-[560px] w-full max-w-[1280px] flex-col justify-end px-5 pb-16 pt-20 lg:px-6">
        <div className="max-w-[600px] rounded-xl bg-black/55 p-6">
          <h1 className="line-clamp-2 max-w-[560px] font-sans text-display-lg text-white max-sm:text-display-md">
            {asset.title}
          </h1>
          {meta && (
            <p className="tnum mt-3 font-sans text-[13px] text-[#D4D4D4]">{meta}</p>
          )}
          {asset.synopsis && (
            <p className="mt-3 line-clamp-3 max-w-[540px] font-sans text-body-lg leading-[1.55] text-[#D4D4D4]">
              {asset.synopsis}
            </p>
          )}
          <div className="mt-6 flex items-center gap-3">
          <ActionButton
            variant="play"
            size="lg"
            label="Play"
            ariaLabel={`Play ${asset.title}`}
            href={hrefForWatch(asset.id)}
            onFocus={() => prewarmTitle(asset.id)}
            onPointerDown={() => prewarmTitle(asset.id)}
            leadingIcon="play"
          />
          <ActionButton
            variant="secondary"
            size="lg"
            label="More info"
            ariaLabel={`More info about ${asset.title}`}
            onPress={() => onOpenDetails(asset)}
          />
          </div>
        </div>
      </div>
    </section>
  );
}
