"use client";

import React, { useMemo } from "react";
import Link from "next/link";
import { Play, X } from "lucide-react";
import type { LibraryAsset, ProcessingJobCard } from "@/types/v3";
import { etaLabel } from "@/lib/catalog-selectors";
import { formatDuration } from "@/lib/formatters";
import { hrefForWatch } from "@/lib/watch-handoff";
import { useJobStages } from "@/hooks/useJobStages";
import { DialogShell } from "../primitives/DialogShell";
import { ProgressRule } from "../primitives/ProgressRule";
import { HeroArt } from "./HeroArt";
import { FactRow, ModalClose, StaticBlock } from "./ModalBits";
import {
  PLAIN_PHASES,
  phaseForStage,
  phaseStates,
  plainForStage,
  type PhaseState,
} from "@/lib/stage-plain";

interface ProcessingModalProps {
  job: ProcessingJobCard | null;
  posterUrl: string | null;
  isOpen: boolean;
  onClose: () => void;
  finishedAsset: LibraryAsset | null;
}

function PhaseList({ states }: { states: PhaseState[] }) {
  return (
    <ol className="mt-5 space-y-1.5">
      {PLAIN_PHASES.map((phase, i) => {
        const state = states[i];
        return (
          <li
            key={phase.id}
            className={`flex items-baseline gap-2.5 text-[13px] ${
              state === "current"
                ? "text-white"
                : state === "done"
                  ? "text-white/60"
                  : "text-white/40"
            }`}
          >
            <span className="w-12 shrink-0 font-mono text-[11px] tabular-nums text-white/40">
              {phase.id} / 6
            </span>
            <span>{phase.name}</span>
            <span className="text-white/40">— {state === "done" ? "done" : state === "current" ? "current" : "waiting"}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function ProcessingModal({ job, posterUrl, isOpen, onClose, finishedAsset }: ProcessingModalProps) {
  const stages = useJobStages(job?.id ?? null, isOpen);

  const states = useMemo<PhaseState[]>(() => {
    if (!job) return PLAIN_PHASES.map(() => "waiting" as PhaseState);
    if (!stages) {
      const current = phaseForStage(job.currentStage);
      return PLAIN_PHASES.map((p) =>
        p.id < current ? "done" : p.id === current ? "current" : "waiting",
      );
    }
    const map = new Map(stages.map((s) => [s.stage, s.status] as [string, string]));
    return phaseStates(map, job.currentStage);
  }, [stages, job]);

  if (!isOpen || (!job && !finishedAsset)) return null;

  const ready = finishedAsset != null;
  const percent = job ? Math.max(0, Math.min(100, Math.floor(job.progressPercent))) : 100;
  const eta = job ? etaLabel(job.etaSeconds, percent) : null;
  const elapsed = job?.elapsedSeconds != null ? formatDuration(job.elapsedSeconds) : null;
  const plain = job ? plainForStage(job.currentStage) : null;
  const heroTitle = ready && finishedAsset ? finishedAsset.title : job?.title ?? "";
  const heroSrc = ready && finishedAsset
    ? finishedAsset.backdropUrl || finishedAsset.posterUrl
    : posterUrl;
  const treatmentUrl = ready && finishedAsset
    ? finishedAsset.titleTreatmentUrl
    : job?.titleTreatmentUrl ?? null;
  const treatmentHolder = ready && finishedAsset ? finishedAsset : job;

  return (
    <DialogShell
      open={isOpen}
      labelledBy={ready ? "sr-ready-title" : "sr-prep-title"}
      width="lg"
      onClose={onClose}
    >
      <div className="relative flex max-h-[90vh] flex-col overflow-hidden overflow-y-auto scrollbar-none">
        <ModalClose
          label={job ? `Close details for ${job.title}` : "Close details"}
          onClose={onClose}
        />
        <HeroArt
          src={heroSrc}
          title={heroTitle}
          titleId={ready ? "sr-ready-title" : "sr-prep-title"}
          dimmed={!ready}
          treatmentUrl={treatmentUrl}
          treatmentDisplay={treatmentHolder?.titleTreatmentDisplay}
        />

        <div className="-mt-px px-8 pb-8 pt-6">
          {!ready && job ? (
            <>
              <div
                role="status"
                aria-label={`Preparing ${job.title}, ${percent} percent${eta ? `, ${eta}` : ""}`}
              >
                <p className="text-[13px] text-[#D4D4D4]">
                  Step {phaseForStage(job.currentStage)} of 6 · {plain?.title}
                </p>
                <div className="mt-3">
                  <ProgressRule
                    fraction={percent / 100}
                    label="Preparation progress"
                    valuetext={`${percent} percent${eta ? `, ${eta}` : ""}`}
                    tone="neutral"
                    height={6}
                  />
                </div>
                <div className="mt-2 flex items-baseline justify-between font-mono text-xs tabular-nums">
                  <span className="font-bold text-white">{percent}%</span>
                  {eta && <span className="text-white/60">{eta}</span>}
                </div>
              </div>

              <p className="mt-4 max-w-[62ch] text-[15px] leading-[1.6] text-[#D4D4D4]">
                {plain?.line}
              </p>

              <PhaseList states={states} />

              <div className="mt-5 space-y-2.5">
                {elapsed && <FactRow label="Elapsed">{elapsed}</FactRow>}
                {eta && <FactRow label="Left">{eta}</FactRow>}
              </div>

              <p className="mt-4 text-[13px] text-white/45">You can keep browsing. This closes when ready.</p>
            </>
          ) : finishedAsset ? (
            <div>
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
              <p className="mt-4 text-[15px] leading-[1.6] text-[#D4D4D4]">Ready to play.</p>
            </div>
          ) : (
            <StaticBlock className="h-[15px] w-2/5 rounded-md" />
          )}
        </div>
      </div>
    </DialogShell>
  );
}

export function UnavailableDialog({
  title,
  isOpen,
  onClose,
}: {
  title: string | null;
  isOpen: boolean;
  onClose: () => void;
}) {
  if (!isOpen || !title) return null;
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
