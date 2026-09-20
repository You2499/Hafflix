"use client";

import React from "react";
import Link from "next/link";
import { Play } from "lucide-react";
import type { LibraryAsset } from "@/types/v3";
import { viewerDuration } from "@/lib/catalog-selectors";
import { TitleArtwork } from "./TitleArtwork";
import { hrefForWatch, prewarmTitle } from "@/lib/watch-handoff";

interface SpotlightProps {
  asset: LibraryAsset;
  onOpenDetails: (asset: LibraryAsset) => void;
}

/** Single static curated feature. Full-bleed, 56-65vh, no rotation. */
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
    <section aria-label={`Featured: ${asset.title}`} className="relative w-full overflow-hidden">
      <div className="absolute inset-0">
        <TitleArtwork src={asset.posterUrl} title={asset.title} layout="hero" eager />
        <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[240px] bg-gradient-to-t from-[#07080B] to-transparent" />
        <div aria-hidden="true" className="absolute inset-y-0 left-0 w-[40%] bg-gradient-to-r from-black/[0.6] to-transparent" />
        <div aria-hidden="true" className="absolute inset-x-0 top-0 h-[80px] bg-gradient-to-b from-black/[0.7] to-transparent" />
      </div>
      <div className="relative z-10 mx-auto flex min-h-[44vh] w-full max-w-[1440px] flex-col justify-end px-5 pb-16 pt-20 lg:px-16">
        <h1 className="max-w-[560px] text-5xl font-black leading-[1.05] tracking-[-0.03em] text-white sm:text-6xl">
          {asset.title}
        </h1>
        {meta && (
          <p className="mt-3 font-mono text-sm tabular-nums text-[#B3B3B3]">{meta}</p>
        )}
        {asset.synopsis && (
          <p className="mt-3 line-clamp-3 max-w-[540px] text-[18px] leading-[1.5] text-[#E5E5E5]">
            {asset.synopsis}
          </p>
        )}
        <div className="mt-6 flex items-center gap-3">
          <Link
            href={hrefForWatch(asset.id)}
            onFocus={() => prewarmTitle(asset.id)}
            onPointerDown={() => prewarmTitle(asset.id)}
            aria-label={`Play ${asset.title}`}
            className="sr-focusable flex h-12 items-center gap-2.5 rounded bg-white px-7 text-base font-bold text-black transition-colors duration-150 hover:bg-[#F40612] hover:text-white"
          >
            <Play className="h-5 w-5 fill-current" aria-hidden="true" />
            Play
          </Link>
          <button
            type="button"
            onClick={() => onOpenDetails(asset)}
            className="sr-focusable flex h-12 items-center gap-2 rounded bg-white/[0.18] px-6 text-base font-semibold text-white backdrop-blur-sm transition-colors duration-150 hover:bg-white/[0.28]"
          >
            More info
          </button>
        </div>
      </div>
    </section>
  );
}
