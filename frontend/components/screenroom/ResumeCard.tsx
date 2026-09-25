"use client";

import React, { useState } from "react";
import Image from "next/image";
import { Film, Play, X } from "lucide-react";
import type { LibraryAsset } from "@/types/v3";
import { treatmentOverlayStyle } from "@/lib/treatment";

export interface ResumeState {
  asset: LibraryAsset;
  fraction: number;
  percent: number;
  remaining: string;
  resumeAt: number;
}

interface ResumeCardProps {
  item: ResumeState;
  onOpenDetails: (asset: LibraryAsset) => void;
  onPlay: (asset: LibraryAsset, resumeAt: number) => void;
  playingId: string | null;
  onRemove: (assetId: string) => void;
  eager?: boolean;
}

/**
 * Resume Watching Movie Card:
 * L0: 16px container, #141414 surface
 * L1: Cover artwork
 * L2: Bottom scrim (strictly bottom 35%)
 * L3: Title treatment
 * L4: Remaining duration badge anchored bottom-right (Inter caption-md tnum)
 * L5: Flush watch-progress rule at bottom edge
 * L6: Hover quick play button and dismiss button
 */
export function ResumeCard({ item, onOpenDetails, onPlay, playingId, onRemove, eager }: ResumeCardProps) {
  const { asset, percent, remaining, resumeAt } = item;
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

  return (
    <article className="group relative w-full select-none">
      {/* Layer 0: 16px Container Plane with Surface Elevation & Vertical Lift */}
      <div className="relative aspect-video w-full overflow-hidden rounded-[16px] bg-[#141414] shadow-md transition-all duration-200 ease-out group-hover:-translate-y-1.5 group-hover:bg-[#1C1C1C] group-hover:shadow-[0_14px_32px_rgba(0,0,0,0.85)] ring-1 ring-inset ring-white/[0.04] group-hover:ring-white/10 transform-gpu [isolation:isolate]">
        {/* Modal open trigger button */}
        <button
          type="button"
          onClick={() => onOpenDetails(asset)}
          aria-label={`${asset.title}, details`}
          className="sr-focusable-over-art absolute inset-0 z-10 rounded-[16px]"
        >
          <span className="sr-only">{asset.title}</span>
        </button>

        {/* Layer 1: Cover Artwork */}
        {asset.posterUrl ? (
          <Image
            src={asset.posterUrl}
            alt=""
            fill
            sizes="(max-width: 640px) 70vw, (max-width: 1024px) 35vw, 320px"
            loading={eager ? "eager" : "lazy"}
            fetchPriority={eager ? "high" : "auto"}
            decoding="async"
            draggable={false}
            onLoad={() => setPosterLoaded(true)}
            onError={() => setPosterFailed(true)}
            className={`object-cover object-center transition-opacity duration-150 ease-out ${
              ready && posterLoaded ? "opacity-100" : "opacity-0"
            }`}
            data-loaded={posterLoaded}
          />
        ) : null}

        {(!asset.posterUrl || (ready && posterFailed)) && (
          <div className="flex h-full w-full items-center justify-center p-3 text-center bg-[#141414]" aria-hidden="true">
            <Film className="h-8 w-8 text-[#333333]" strokeWidth={1.25} />
          </div>
        )}

        {/* Layer 2: Bottom Scrim */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-[40%] scrim-card-bottom"
        />

        {/* Layer 3: Title Treatment (respecting admin positioning) */}
        {asset.titleTreatmentUrl ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute z-10 origin-bottom"
            style={treatmentOverlayStyle(asset.titleTreatmentDisplay, { y: 5, w: 76 })}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={asset.titleTreatmentUrl}
              alt=""
              draggable={false}
              decoding="async"
              onLoad={() => setTreatmentLoaded(true)}
              onError={() => setTreatmentFailed(true)}
              className={`w-full max-h-[44px] sm:max-h-[50px] object-contain object-bottom-left transition-opacity duration-150 ease-out ${
                showTreatment ? "opacity-100" : "opacity-0"
              }`}
            />
          </div>
        ) : (
          <div className="pointer-events-none absolute bottom-3 left-3 sm:bottom-3.5 sm:left-3.5 z-10 max-w-[75%] drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
            <h3 className="line-clamp-2 font-sans text-xs sm:text-sm font-semibold leading-tight text-white">
              {asset.title}
            </h3>
          </div>
        )}

        {/* Layer 4: Remaining Duration Badge (Bottom-Right) */}
        <div className="absolute right-2.5 bottom-2.5 z-20 pointer-events-none">
          <span className="rounded-full bg-black/80 px-2.5 py-0.5 font-sans text-caption-md font-medium text-white/90 backdrop-blur-sm ring-1 ring-inset ring-white/10 tnum">
            {remaining}
          </span>
        </div>

        {/* Layer 5: Flush Bottom Progress Rule */}
        <div className="absolute inset-x-0 bottom-0 z-20 h-1 bg-[#262626]">
          <div
            className="h-full bg-[#E60023] transition-all duration-150 ease-linear"
            style={{ width: `${percent}%` }}
            role="progressbar"
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
          />
        </div>

        {/* Layer 6: Quick Play Action on hover */}
        <button
          type="button"
          onClick={() => onPlay(asset, resumeAt)}
          disabled={busy}
          aria-label={busy ? `Loading ${asset.title}` : `Resume ${asset.title}, ${remaining}`}
          className="sr-focusable absolute inset-0 z-20 m-auto flex h-10 w-10 items-center justify-center rounded-full bg-white text-black shadow-2xl opacity-0 transition-all duration-150 ease-out hover:scale-105 hover:bg-[#E8E8E8] active:bg-[#D4D4D4] disabled:cursor-wait group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <Play className="ml-0.5 h-4 w-4 fill-current" aria-hidden="true" />
        </button>

        {/* Layer 6: Dismiss from Continue Watching */}
        <button
          type="button"
          aria-label={`Remove ${asset.title} from continue watching`}
          onClick={() => onRemove(asset.id)}
          className="sr-focusable absolute right-2.5 top-2.5 z-20 flex h-8 w-8 items-center justify-center rounded-full bg-black/80 font-sans text-white/70 backdrop-blur-sm ring-1 ring-inset ring-white/10 opacity-0 transition-all duration-150 ease-out hover:bg-black hover:text-white group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </article>
  );
}
