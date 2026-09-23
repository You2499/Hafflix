"use client";

import React from "react";
import Link from "next/link";
import { Film, Play, X } from "lucide-react";
import type { LibraryAsset, ProcessingJobCard } from "@/types/v3";
import { etaLabel } from "@/lib/catalog-selectors";
import { formatDuration } from "@/lib/formatters";
import { treatmentOverlayStyle, treatmentScale } from "@/lib/treatment";
import { getStageTitle, STAGE_METADATA } from "@/lib/stage-descriptors";
import type { StageInfo } from "@/lib/stage-descriptors";
import { TitleArtwork } from "./TitleArtwork";
import { DialogShell } from "./primitives/DialogShell";
import { ProgressRule } from "./primitives/ProgressRule";
import { hrefForWatch } from "@/lib/watch-handoff";

interface PreparationDialogProps {
  job: ProcessingJobCard | null;
  posterUrl: string | null;
  isOpen: boolean;
  onClose: () => void;
  finishedAsset: LibraryAsset | null;
}

function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded border border-white/30 px-1.5 py-px text-[11px] font-semibold tracking-wide text-white/80">
      {children}
    </span>
  );
}

function SideRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <p className="text-[13px] leading-relaxed">
      <span className="text-white/40">{label}: </span>
      <span className="text-[#D4D4D4]">{children}</span>
    </p>
  );
}

function stageInfoFor(stage: string): StageInfo | null {
  return (STAGE_METADATA as Record<string, StageInfo | undefined>)[stage] ?? null;
}

/** Processing-state modal in the published-modal dress: backdrop hero with
 * title, overlapping status pill, meta + stage detail grid. In-place swap
 * to Play when the job lands. */
export function PreparationDialog({ job, posterUrl, isOpen, onClose, finishedAsset }: PreparationDialogProps) {
  if (!job && !finishedAsset) return null;
  const ready = finishedAsset != null;
  const percent = job ? Math.max(0, Math.min(100, Math.floor(job.progressPercent))) : 100;
  const eta = job ? etaLabel(job.etaSeconds, percent) : null;
  const stageTitle = job ? getStageTitle(job.currentStage) : null;
  const info = job ? stageInfoFor(job.currentStage) : null;
  const elapsed = job?.elapsedSeconds != null ? formatDuration(job.elapsedSeconds) : null;
  // Title treatment mirrors published movies: the processing endpoint
  // already ships the overlay URL when one exists — render it, text only
  // as the fallback (e.g. treatment not cut yet).
  const treatmentUrl = ready && finishedAsset
    ? finishedAsset.titleTreatmentUrl
    : job?.titleTreatmentUrl ?? null;
  const treatmentHolder = ready && finishedAsset ? finishedAsset : job;
  const heroScale = treatmentHolder ? treatmentScale(treatmentHolder) : 1;
  const heroPlacement = treatmentHolder?.titleTreatmentDisplay;
  const heroPlaced =
    heroPlacement != null &&
    (heroPlacement.x != null || heroPlacement.y != null || heroPlacement.w != null);
  const heroTitle = ready && finishedAsset ? finishedAsset.title : job?.title ?? "";

  return (
    <DialogShell
      open={isOpen}
      labelledBy={ready ? "sr-ready-title" : "sr-prep-title"}
      width="lg"
      onClose={onClose}
    >
      <div className="scrollbar-none relative flex max-h-[90vh] flex-col overflow-hidden overflow-y-auto">
        <button
          type="button"
          onClick={onClose}
          aria-label={job ? `Close details for ${job.title}` : "Close details"}
          className="sr-focusable absolute right-4 top-4 z-30 flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.62] text-white transition hover:bg-white hover:text-black"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <div className="relative h-[340px] w-full shrink-0 overflow-hidden bg-black sm:h-[440px]">
          {posterUrl || (ready && (finishedAsset.backdropUrl || finishedAsset.posterUrl)) ? (
            <TitleArtwork
              src={ready && finishedAsset ? finishedAsset.backdropUrl || finishedAsset.posterUrl : posterUrl}
              title={ready && finishedAsset ? finishedAsset.title : job?.title ?? ""}
              layout="hero"
              eager
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center" aria-hidden="true">
              <Film className="h-16 w-16 text-zinc-700" strokeWidth={1.25} />
            </div>
          )}
          <div aria-hidden="true" className="absolute inset-x-0 top-0 h-[22%] bg-gradient-to-b from-black/[0.45] to-transparent" />
          <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-[#0B0B0C] via-[#0B0B0C]/[.55] to-transparent" />
          {treatmentUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={treatmentUrl}
              alt=""
              aria-hidden="true"
              draggable={false}
              decoding="async"
              className={`pointer-events-none absolute z-10 max-h-[32%] object-contain drop-shadow-[0_2px_12px_rgba(0,0,0,0.9)] ${
                heroPlaced ? "" : "bottom-24 left-8 w-[52%]"
              }`}
              style={
                heroPlaced
                  ? treatmentOverlayStyle(treatmentHolder?.titleTreatmentDisplay, { y: 22, w: 52 })
                  : heroScale !== 1
                    ? { width: `calc(52% * ${heroScale})` }
                    : undefined
              }
            />
          ) : null}
          {treatmentUrl ? (
            <h2 id={ready ? "sr-ready-title" : "sr-prep-title"} className="sr-only">
              {heroTitle}
            </h2>
          ) : (
            <h2
              id={ready ? "sr-ready-title" : "sr-prep-title"}
              className="absolute inset-x-8 bottom-24 z-10 line-clamp-2 text-[40px] font-extrabold leading-[1.02] tracking-[-0.02em] text-white"
            >
              {heroTitle}
            </h2>
          )}
          <div className="absolute inset-x-8 bottom-7 z-20 flex items-center gap-3">
            {!ready && job ? (
              <div
                role="status"
                aria-label={`Preparing ${job.title}, ${percent} percent${eta ? `, ${eta}` : ""}`}
                className="inline-flex h-[52px] min-w-[180px] items-center justify-center gap-2.5 rounded-full border border-white/20 bg-white/[0.08] px-[30px] text-[17px] font-bold text-white backdrop-blur-md"
              >
                <span className="relative flex h-2.5 w-2.5" aria-hidden="true">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#E50914] opacity-60" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[#E50914]" />
                </span>
                {percent}%
              </div>
            ) : finishedAsset ? (
              <Link
                href={hrefForWatch(finishedAsset.id)}
                autoFocus
                onClick={onClose}
                aria-label={`Play ${finishedAsset.title}`}
                className="sr-focusable inline-flex h-[52px] min-w-[180px] items-center justify-center gap-2.5 rounded-full bg-white px-[30px] text-[17px] font-bold text-black transition-colors duration-150 hover:bg-[#E8E8E8] active:bg-[#D4D4D4]"
              >
                <Play className="h-5 w-5 fill-black" aria-hidden="true" />
                Play
              </Link>
            ) : null}
          </div>
        </div>

        <div className="relative z-10 px-8 pb-8 pt-7">
          {!ready && job ? (
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <p className="font-mono text-[13px] tabular-nums text-[#D4D4D4]">
                  {stageTitle ?? "Preparing"}
                </p>
                <Chip>Preparing</Chip>
                {info && <Chip>{`Phase ${info.phaseIndex}`}</Chip>}
                {elapsed && (
                  <span className="font-mono text-[13px] tabular-nums text-white/45">
                    {elapsed} elapsed
                  </span>
                )}
              </div>

              <div className="mt-5">
                <ProgressRule
                  fraction={percent / 100}
                  label="Preparation progress"
                  valuetext={`${percent} percent${eta ? `, ${eta}` : ""}${stageTitle ? `, stage ${stageTitle}` : ""}`}
                  tone="signal"
                  height={6}
                />
                <div className="mt-2 flex items-baseline justify-between font-mono text-xs tabular-nums">
                  <span className="font-bold text-white">{percent}%</span>
                  {eta && <span className="text-white/60">{eta}</span>}
                </div>
              </div>

              <div className="mt-5 grid gap-8 sm:grid-cols-[minmax(0,1fr)_230px]">
                <div>
                  {info ? (
                    <p className="max-w-[62ch] text-[15px] leading-[1.6] text-[#D4D4D4]">
                      {info.descriptor}
                    </p>
                  ) : (
                    <p className="max-w-[62ch] text-[15px] leading-[1.6] text-[#D4D4D4]">
                      Working through the pipeline — verification, analysis, encodes, packaging, and checks.
                    </p>
                  )}
                  {info && (
                    <p className="mt-2 font-mono text-[11px] leading-relaxed text-white/40">
                      {info.technicalDetails}
                    </p>
                  )}
                  <p className="mt-3 text-[13px] text-white/45">You can keep browsing.</p>
                </div>
                <div className="space-y-2.5">
                  {info && (
                    <>
                      <SideRow label="Phase">{info.phase}</SideRow>
                      <SideRow label="Stage">{info.title}</SideRow>
                    </>
                  )}
                  {elapsed && <SideRow label="Elapsed">{elapsed}</SideRow>}
                  {eta && <SideRow label="ETA">{eta}</SideRow>}
                </div>
              </div>
            </>
          ) : finishedAsset ? (
            <p className="text-[15px] leading-[1.6] text-[#D4D4D4]">Ready to play.</p>
          ) : null}
        </div>
      </div>
    </DialogShell>
  );
}

interface UnavailableDialogProps {
  title: string | null;
  isOpen: boolean;
  onClose: () => void;
}

export function UnavailableDialog({ title, onClose }: UnavailableDialogProps) {
  if (!title) return null;
  return (
    <DialogShell open labelledBy="sr-unavail-title" width="sm" onClose={onClose}>
      <div className="p-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#A8A8A8]">
              Not available
            </p>
            <h3 id="sr-unavail-title" className="mt-1 text-[18px] font-bold text-white">
              {title}
            </h3>
          </div>
          <button
            type="button"
            autoFocus
            aria-label="Close"
            onClick={onClose}
            className="sr-focusable flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-400 transition hover:bg-white/[0.08] hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <p className="mt-3 text-[15px] leading-[1.55] text-[#D4D4D4]">
          This title can’t play right now. Pick something else.
        </p>
        <p className="mt-1 text-[13px] text-[#737373]">Nothing to do on your end.</p>
        <button
          type="button"
          onClick={onClose}
          className="sr-focusable mt-4 h-11 w-full rounded-[10px] bg-white/[0.10] text-[15px] font-semibold text-white transition hover:bg-white/[0.16]"
        >
          Choose something else
        </button>
      </div>
    </DialogShell>
  );
}
