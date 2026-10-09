"use client";

import React, { useState } from "react";
import { Film, Play } from "lucide-react";
import type { LibraryAsset } from "@/types/v3";
import { optimizedTreatment, treatmentOverlayStyle } from "@/lib/treatment";
import { useDecodedImgRef } from "@/lib/img-ready";
import { SkeletonImage } from "./primitives/SkeletonImage";

interface PosterCardProps {
  asset: LibraryAsset;
  onOpenDetails: (asset: LibraryAsset) => void;
  onPlay: (asset: LibraryAsset) => void;
  playingId: string | null;
  eager?: boolean;
}

/**
 * 7-Layer Cinema Catalog Card:
 * L0: 16px container plane, #141414 surface, 1px subtle hairline border
 * L1: Cover artwork (eager/lazy, CLS-safe aspect-video)
 * L2: Bottom scrim restricted strictly to bottom 35% so artwork stays bright
 * L3: SVG/PNG title treatment (or Hafflix Sans headline fallback)
 * L4: Format chips (4K, HDR, 5.1)
 * L6: Quick Play CTA & WCAG-compliant white focus ring
 */
export function PosterCard({ asset, onOpenDetails, onPlay, playingId, eager }: PosterCardProps) {
  const [posterLoaded, setPosterLoaded] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const [treatmentLoaded, setTreatmentLoaded] = useState(false);
  const [treatmentFailed, setTreatmentFailed] = useState(false);
  const busy = playingId === asset.id;

  const hasTreatment = !!asset.titleTreatmentUrl;
  const posterSettled = posterLoaded || posterFailed || !asset.posterUrl;
  const treatmentSettled = treatmentLoaded || treatmentFailed || !hasTreatment;
  const ready = posterSettled && treatmentSettled;
  const showTreatment = ready && posterLoaded && treatmentLoaded;

  // Cache-hot treatment can decode before onLoad attaches — resolve on mount.
  const treatmentRef = useDecodedImgRef(
    () => setTreatmentLoaded(true),
    () => setTreatmentFailed(true),
  );

  return (
    <article className="group relative w-full select-none">
      {/* Layer 0: 16px Container Plane with Surface Elevation & Vertical Lift.
          Transparent until art arrives — no wash, ring carries the shape. */}
      <div className="relative aspect-video w-full overflow-hidden rounded-[16px] bg-transparent shadow-md transition-all duration-200 ease-out group-hover:-translate-y-1 group-hover:bg-[#1C1C1C] group-hover:shadow-[0_16px_36px_rgba(0,0,0,0.85)] ring-1 ring-inset ring-white/[0.04] transform-gpu [isolation:isolate]">
        {/* Modal open trigger button (full card click surface) */}
        <button
          type="button"
          onClick={() => onOpenDetails(asset)}
          aria-label={`${asset.title}, view details`}
          className="sr-focusable-over-art absolute inset-0 z-10 rounded-[16px]"
        >
          <span className="sr-only">{asset.title}</span>
        </button>

        {/* Layer 1: Cover Artwork — held until the treatment is also decoded
            so photo + logo reveal in the same instant (or photo alone when
            there is no treatment) */}
        {asset.posterUrl ? (
          <SkeletonImage
            src={asset.posterUrl}
            alt=""
            sizes="(max-width: 640px) 70vw, (max-width: 1024px) 35vw, 320px"
            eager={eager}
            reveal={!hasTreatment || treatmentLoaded || treatmentFailed}
            onLoad={() => setPosterLoaded(true)}
            onError={() => setPosterFailed(true)}
          />
        ) : null}

        {/* Artwork fallback when image fails or is missing */}
        {(!asset.posterUrl || (ready && posterFailed)) && (
          <div
            className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center bg-[#141414]"
            aria-hidden="true"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/hafflix-logo.png"
              alt=""
              draggable={false}
              className="max-h-7 max-w-full object-contain opacity-75"
            />
            <span className="line-clamp-2 font-sans text-xs font-semibold leading-tight text-white/80">
              {asset.title}
            </span>
          </div>
        )}

        {/* Layer 2: Scrim strictly over decoded art — never on empty card */}
        {posterLoaded && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-[45%] scrim-card-bottom"
          />
        )}

        {/* Layer 3: Title Treatment SVG/PNG (respecting admin positioning) or Title Text Fallback */}
        {asset.titleTreatmentUrl ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute z-10 origin-bottom"
            style={treatmentOverlayStyle(asset.titleTreatmentDisplay, { y: 5, w: 76 })}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={treatmentRef}
              src={optimizedTreatment(asset.titleTreatmentUrl) ?? asset.titleTreatmentUrl}
              alt=""
              width={600}
              height={200}
              draggable={false}
              loading="lazy"
              fetchPriority="low"
              decoding="async"
              onLoad={() => setTreatmentLoaded(true)}
              onError={() => setTreatmentFailed(true)}
              className={`w-full max-h-[44px] sm:max-h-[50px] object-contain object-bottom-left transition-opacity duration-150 ease-out ${
                showTreatment ? "opacity-100" : "opacity-0"
              }`}
            />
          </div>
        ) : (
          <div className="pointer-events-none absolute bottom-3 left-3 sm:bottom-3.5 sm:left-3.5 z-10 max-w-[80%] drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
            <h3 className="line-clamp-2 font-sans text-xs sm:text-sm font-semibold leading-tight text-white">
              {asset.title}
            </h3>
          </div>
        )}

        {/* Layer 6: Quick Play Button (floating center on hover/focus - 40px circle) */}
        <button
          type="button"
          onClick={() => onPlay(asset)}
          disabled={busy}
          aria-label={busy ? `Loading ${asset.title}` : `Play ${asset.title}`}
          className="sr-focusable absolute inset-0 z-20 m-auto flex h-10 w-10 items-center justify-center rounded-full bg-white text-black shadow-2xl opacity-0 transition-all duration-150 ease-out hover:scale-105 hover:bg-[#E8E8E8] active:bg-[#D4D4D4] disabled:cursor-wait group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <Play className="ml-0.5 h-4 w-4 fill-current" aria-hidden="true" />
        </button>
      </div>
    </article>
  );
}
