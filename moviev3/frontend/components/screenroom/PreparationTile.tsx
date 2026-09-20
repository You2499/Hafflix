"use client";

import React from "react";
import type { ProcessingJobCard } from "@/types/v3";
import { etaLabel } from "@/lib/catalog-selectors";
import { TitleArtwork } from "./TitleArtwork";
import { ProgressRule } from "./primitives/ProgressRule";

interface PreparationTileProps {
  job: ProcessingJobCard;
  posterUrl: string | null;
  onOpen: (job: ProcessingJobCard) => void;
}

/** Dimmed preparing tile: gold pill + gold rule, never shows Play. */
export function PreparationTile({ job, posterUrl, onOpen }: PreparationTileProps) {
  const percent = Math.max(0, Math.min(100, Math.floor(job.progressPercent)));
  const eta = etaLabel(job.etaSeconds, percent);
  return (
    <article className="group relative w-full">
      <button
        type="button"
        onClick={() => onOpen(job)}
        aria-label={`${job.title}, preparing, ${percent} percent, ${eta}`}
        className="sr-focusable block w-full rounded-[14px] text-left"
      >
        <div className="relative aspect-video w-full overflow-hidden rounded-[14px] bg-[#101012] transition-colors duration-150 group-hover:border-white/[0.16]">
          <div className="absolute inset-0 brightness-[0.82] saturate-[0.55]">
            <TitleArtwork src={posterUrl} title={job.title} layout="poster" />
          </div>
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-black/[0.55]" />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_top,rgba(0,0,0,0.92)_0%,rgba(0,0,0,0.68)_30%,rgba(0,0,0,0.28)_55%,transparent_74%)]"
          />
          <div className="absolute left-[10px] top-[10px] z-20">
            <span className="flex h-[22px] items-center rounded-full border border-[#E50914] bg-[#E50914]/[.16] px-2.5 text-[10px] font-extrabold uppercase tracking-[0.08em] text-[#E50914]">
              Preparing
            </span>
          </div>
          <div className="pointer-events-none absolute inset-x-[12px] bottom-[12px] z-10">
            <h3 className="truncate text-[15px] font-semibold leading-tight text-white/[0.92]">
              {job.title}
            </h3>
            <div className="mt-2">
              <ProgressRule
                fraction={percent / 100}
                label={`Preparing ${job.title}`}
                valuetext={`${percent} percent, ${eta}`}
                tone="gilt"
                height={3}
              />
            </div>
            <div className="mt-1.5 flex items-baseline justify-between font-mono text-xs tabular-nums">
              <span className="font-semibold text-[#E50914]">{percent}%</span>
              <span className="text-[#8A8882]">{eta}</span>
            </div>
          </div>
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
