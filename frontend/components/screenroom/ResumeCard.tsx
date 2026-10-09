"use client";

import React, { useState } from "react";
import { Play, RotateCcw, X } from "lucide-react";
import type { LibraryAsset } from "@/types/v3";
import { optimizedTreatment, treatmentOverlayStyle } from "@/lib/treatment";
import { useDecodedImgRef } from "@/lib/img-ready";
import { SkeletonImage } from "./primitives/SkeletonImage";

export interface ResumeState {
  asset: LibraryAsset;
  fraction: number;
  percent: number;
  remaining: string;
  resumeAt: number;
  /** Next unwatched stinger jump (credit-marked titles parked in credits). */
  stingerJump?: { label: string; at: number } | null;
}

interface ResumeCardProps {
  item: ResumeState;
  onOpenDetails: (asset: LibraryAsset) => void;
  onPlay: (asset: LibraryAsset, resumeAt: number) => void;
  onRestart: (asset: LibraryAsset) => void;
  onStingerJump: (asset: LibraryAsset, at: number) => void;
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
 * L4: Remaining duration badge anchored bottom-right (Hafflix Sans caption-md tnum)
 * L5: Flush watch-progress rule at bottom edge
 * L6: Hover quick play button and dismiss button
 */
export function ResumeCard({ item, onOpenDetails, onPlay, onRestart, onStingerJump, playingId, onRemove, eager }: ResumeCardProps) {
  const { asset, percent, remaining, resumeAt, stingerJump } = item;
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
      {/* Layer 0: 16px Container Plane — transparent until art arrives. */}
      <div className="relative aspect-video w-full overflow-hidden rounded-[16px] bg-transparent shadow-md transition-all duration-200 ease-out group-hover:-translate-y-1 group-hover:bg-[#1C1C1C] group-hover:shadow-[0_16px_36px_rgba(0,0,0,0.85)] ring-1 ring-inset ring-white/[0.04] transform-gpu [isolation:isolate]">
        {/* Modal open trigger button */}
        <button
          type="button"
          onClick={() => onOpenDetails(asset)}
          aria-label={`${asset.title}, details`}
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

        {(!asset.posterUrl || (ready && posterFailed)) && (
          <div className="flex h-full w-full items-center justify-center p-3 text-center bg-[#141414]" aria-hidden="true">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/hafflix-logo.png"
              alt=""
              draggable={false}
              className="max-h-7 max-w-full object-contain opacity-75"
            />
          </div>
        )}

        {/* Layer 2: Bottom Scrim — strictly over decoded art */}
        {posterLoaded && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-[40%] scrim-card-bottom"
          />
        )}

        {/* Layer 3: Title Treatment (respecting admin positioning) */}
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
          <div className="pointer-events-none absolute bottom-3 left-3 sm:bottom-3.5 sm:left-3.5 z-10 max-w-[75%] drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
            <h3 className="line-clamp-2 font-sans text-xs sm:text-sm font-semibold leading-tight text-white">
              {asset.title}
            </h3>
          </div>
        )}

        {/* Layer 4: Remaining Duration Badge (Bottom-Right) — or the red
            stinger indicator when parked in credits with stingers ahead.
            Display only: every play path jumps, never this badge. */}
        <div className="absolute right-2.5 bottom-2.5 z-20 pointer-events-none">
          {stingerJump ? (
            <span className="stinger-jump-pill rounded-[6px] px-2.5 py-0.5 font-sans text-caption-md font-semibold tnum shadow-lg">
              {stingerJump.label}
            </span>
          ) : (
            <span className="rounded-[6px] bg-black/80 px-2.5 py-0.5 font-sans text-caption-md font-medium text-white/90 backdrop-blur-sm ring-1 ring-inset ring-white/10 tnum pointer-events-none">
              {remaining}
            </span>
          )}
        </div>

        {/* Layer 6: Quick Play Action on hover — jumps to the next stinger
            when parked in credits with stingers ahead, resumes otherwise. */}
        <button
          type="button"
          onClick={() => (stingerJump ? onStingerJump(asset, stingerJump.at) : onPlay(asset, resumeAt))}
          disabled={busy}
          aria-label={busy ? `Loading ${asset.title}` : stingerJump ? `${stingerJump.label}, ${asset.title}` : `Resume ${asset.title}, ${remaining}`}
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

        {/* Restart from beginning — hover twin of the dismiss button. */}
        <button
          type="button"
          aria-label={`Restart ${asset.title} from the beginning`}
          onClick={() => onRestart(asset)}
          className="sr-focusable absolute right-12 top-2.5 z-20 flex h-8 w-8 items-center justify-center rounded-full bg-black/80 font-sans text-white/70 backdrop-blur-sm ring-1 ring-inset ring-white/10 opacity-0 transition-all duration-150 ease-out hover:bg-black hover:text-white group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

        {/* Detached progress rule: 65% width on a breath of air below the card.
           Fades out while the card lifts so it never floats disconnected,
           and returns the moment the lift ends. */}
        <div
          className="mx-auto mt-2 h-1 w-[65%] overflow-hidden rounded-full bg-[#262626] transition-opacity duration-150 ease-out group-hover:opacity-0"
          role="progressbar"
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={stingerJump ? stingerJump.label : `${remaining} left`}
        >
          <div
            className="h-full rounded-full bg-[#E60023] transition-all duration-150 ease-linear"
            style={{ width: `${percent}%` }}
          />
        </div>
    </article>
  );
}
