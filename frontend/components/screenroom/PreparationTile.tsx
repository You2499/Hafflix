"use client";

import React, { useState } from "react";
import type { ProcessingJobCard } from "@/types/v3";
import { etaLabel } from "@/lib/catalog-selectors";
import { treatmentOverlayStyle } from "@/lib/treatment";
import { TitleArtwork } from "./TitleArtwork";
import { ProgressRule } from "./primitives/ProgressRule";

interface PreparationTileProps {
  job: ProcessingJobCard;
  posterUrl: string | null;
  onOpen: (job: ProcessingJobCard) => void;
}

/** Preparing tile: cover + treatment overlay (when cut) + gold pill,
 *  progress rule below exactly like continue-watching. Never shows Play. */
export function PreparationTile({ job, posterUrl, onOpen }: PreparationTileProps) {
  const percent = Math.max(0, Math.min(100, Math.floor(job.progressPercent)));
  const eta = etaLabel(job.etaSeconds, percent);
  const [treatmentLoaded, setTreatmentLoaded] = useState(false);
  const [treatmentFailed, setTreatmentFailed] = useState(false);
  const hasTreatment = !!job.titleTreatmentUrl && !treatmentFailed;
  return (
    <article className="group relative w-full">
      <button
        type="button"
        onClick={() => onOpen(job)}
        aria-label={`${job.title}, preparing, ${percent} percent, ${eta}`}
        className="sr-focusable block w-full rounded-[14px] text-left"
      >
        <div className="relative aspect-video w-full overflow-hidden rounded-[14px] bg-[#101012] transition-all duration-200 ease-out group-hover:-translate-y-1.5 group-hover:scale-[1.04] group-hover:border-white/[0.16]">
          <div className="absolute inset-0 brightness-[0.82] saturate-[0.55]">
            <TitleArtwork src={posterUrl} title={job.title} layout="wide" />
          </div>
          {hasTreatment ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute z-10 origin-bottom"
              style={treatmentOverlayStyle(job.titleTreatmentDisplay, { y: 5, w: 76 })}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={job.titleTreatmentUrl as string}
                alt=""
                draggable={false}
                decoding="async"
                onLoad={() => setTreatmentLoaded(true)}
                onError={() => setTreatmentFailed(true)}
                className={`w-full drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)] transition-opacity duration-200 ${treatmentLoaded ? "opacity-100" : "opacity-0"}`}
              />
            </div>
          ) : null}
          <div className="absolute left-[10px] top-[10px] z-20">
            <span className="flex h-[22px] items-center rounded-full border border-[#E50914] bg-[#E50914]/[.16] px-2.5 text-[10px] font-extrabold uppercase tracking-[0.08em] text-[#E50914]">
              Preparing
            </span>
          </div>
        </div>
      </button>
      <div className="mx-auto mt-2.5 w-[65%]">
        <ProgressRule
          fraction={percent / 100}
          label={`Preparing ${job.title}`}
          valuetext={`${percent} percent preparing`}
          tone="signal"
          height={3}
        />
      </div>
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
    <article className="group relative w-full">
      <button
        type="button"
        onClick={onOpen}
        aria-label={`${title}, not available`}
        className="sr-focusable block w-full rounded-[14px] text-left"
      >
        <div className="relative aspect-video w-full overflow-hidden rounded-[14px] bg-[#101012] brightness-[0.6]">
          <div className="flex h-full w-full items-center justify-center p-3 text-center" aria-hidden="true">
            <span className="line-clamp-2 text-sm font-semibold text-white">{title}</span>
          </div>
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-black/[0.55]" />
          <div className="absolute left-[10px] top-[10px] z-20">
            <span className="flex h-[22px] items-center rounded-full bg-white/10 px-2.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#A8A8A8]">
              Not available
            </span>
          </div>
          <div className="pointer-events-none absolute inset-x-[12px] bottom-[12px] z-10">
            <h3 className="truncate text-[15px] font-semibold text-white">{title}</h3>
          </div>
        </div>
      </button>
    </article>
  );
}
