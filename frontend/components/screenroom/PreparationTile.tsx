"use client";

import React, { useState } from "react";
import type { ProcessingJobCard } from "@/types/v3";
import { etaLabel } from "@/lib/catalog-selectors";
import { optimizedTreatment, treatmentOverlayStyle } from "@/lib/treatment";
import { useDecodedImgRef } from "@/lib/img-ready";
import { TitleArtwork } from "./TitleArtwork";

interface PreparationTileProps {
  job: ProcessingJobCard;
  posterUrl: string | null;
  onOpen: (job: ProcessingJobCard) => void;
}

/**
 * Preparing Movie Card:
 * L0: 16px container, #141414 surface
 * L1: Artwork (dimmed 70% brightness)
 * L2: Bottom scrim
 * L3: Title treatment
 * L4: Solid status pill (PREPARING · 58%) with static red dot. Zero pulse!
 * L5: Flush deterministic progress bar at bottom edge
 */
export function PreparationTile({ job, posterUrl, onOpen }: PreparationTileProps) {
  const percent = Math.max(0, Math.min(100, Math.floor(job.progressPercent)));
  const eta = etaLabel(job.etaSeconds, percent);
  const [treatmentLoaded, setTreatmentLoaded] = useState(false);
  const [treatmentFailed, setTreatmentFailed] = useState(false);
  const [artSettled, setArtSettled] = useState(!posterUrl);
  const hasTreatment = !!job.titleTreatmentUrl && !treatmentFailed;

  // Cache-hot treatment can decode before onLoad attaches — resolve on mount.
  const treatmentRef = useDecodedImgRef(
    () => setTreatmentLoaded(true),
    () => setTreatmentFailed(true),
  );

  return (
    <article className="group relative w-full select-none">
      <button
        type="button"
        onClick={() => onOpen(job)}
        aria-label={`${job.title}, preparing, ${percent} percent, ${eta}`}
        className="sr-focusable block w-full rounded-[16px] text-left"
      >
        {/* Layer 0: Container — transparent until art arrives. */}
        <div className="relative aspect-video w-full overflow-hidden rounded-[16px] bg-transparent shadow-md transition-all duration-200 ease-out group-hover:-translate-y-1 group-hover:bg-[#1C1C1C] group-hover:shadow-[0_16px_36px_rgba(0,0,0,0.85)] ring-1 ring-inset ring-white/[0.04] transform-gpu [isolation:isolate]">
          {/* Layer 1: Cover Artwork — held until the treatment is decoded */}
          <div className="absolute inset-0 brightness-[0.70] saturate-[0.60]">
            <TitleArtwork
              src={posterUrl}
              title={job.title}
              layout="wide"
              reveal={!hasTreatment || treatmentLoaded || treatmentFailed}
              onLoad={() => setArtSettled(true)}
              onError={() => setArtSettled(true)}
            />
          </div>

          {/* Layer 2: Scrim — strictly over decoded art */}
          {posterUrl && artSettled && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-[40%] scrim-card-bottom"
            />
          )}

          {/* Layer 3: Title Treatment (revealed with the artwork, never before it) */}
          {hasTreatment ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute z-10 origin-bottom"
              style={treatmentOverlayStyle(job.titleTreatmentDisplay, { y: 5, w: 76 })}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                ref={treatmentRef}
                src={optimizedTreatment(job.titleTreatmentUrl) ?? (job.titleTreatmentUrl as string)}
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
                  artSettled && treatmentLoaded ? "opacity-100" : "opacity-0"
                }`}
              />
            </div>
          ) : (
            <div className="pointer-events-none absolute bottom-3 left-3 sm:bottom-3.5 sm:left-3.5 z-10 max-w-[75%] drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
              <h3 className="line-clamp-2 font-sans text-xs sm:text-sm font-semibold leading-tight text-white">
                {job.title}
              </h3>
            </div>
          )}

          {/* Layer 4: ETA Badge (Bottom-Right) */}
          <div className="absolute right-2.5 bottom-2.5 z-20">
            <span className="rounded-[6px] bg-black/80 px-2.5 py-0.5 font-sans text-caption-md font-medium text-[#D4D4D4] backdrop-blur-sm ring-1 ring-inset ring-white/10 tnum">
              {eta}
            </span>
          </div>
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
          aria-label={`${job.title} preparing, ${percent} percent`}
        >
          <div
            className="h-full rounded-full bg-[#E60023] transition-all duration-150 ease-linear"
            style={{ width: `${percent}%` }}
          />
        </div>
      </button>
    </article>
  );
}

interface UnavailableTileProps {
  title: string;
  onOpen: () => void;
}

/** Failed title: dimmed, honest pill, no retry theater. */
export function UnavailableTile({ title, onOpen }: UnavailableTileProps) {
  return (
    <article className="group relative w-full select-none">
      <button
        type="button"
        onClick={onOpen}
        aria-label={`${title}, not available`}
        className="sr-focusable block w-full rounded-[16px] text-left"
      >
        <div className="relative aspect-video w-full overflow-hidden rounded-[16px] bg-[#141414] brightness-[0.70] ring-1 ring-inset ring-white/[0.04]">
          <div className="flex h-full w-full items-center justify-center p-3 text-center" aria-hidden="true">
            <span className="line-clamp-2 font-sans text-sm font-semibold text-white/70">{title}</span>
          </div>
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-black/55" />
          <div className="absolute left-2.5 top-2.5 z-20">
            <span className="inline-flex items-center rounded-[6px] bg-[#2A1616] px-2.5 py-0.5 font-sans text-caption-md font-bold uppercase tracking-wider text-[#FF5C5C] ring-1 ring-inset ring-[#FF5C5C]/20">
              Failed
            </span>
          </div>
          <div className="pointer-events-none absolute inset-x-3 bottom-3 z-10">
            <h3 className="truncate font-sans text-sm font-semibold text-white">{title}</h3>
          </div>
          <div className="absolute inset-x-0 bottom-0 z-20 h-1 bg-[#FF4D4D]" />
        </div>
      </button>
    </article>
  );
}
