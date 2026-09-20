"use client";

import React from "react";
import Link from "next/link";
import { Play, X } from "lucide-react";
import type { LibraryAsset, ProcessingJobCard } from "@/types/v3";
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

/** 440px quiet usher. In-place swap to Play when the job lands. */
export function PreparationDialog({ job, posterUrl, isOpen, onClose, finishedAsset }: PreparationDialogProps) {
  if (!job && !finishedAsset) return null;
  const ready = finishedAsset != null;
  const percent = job ? Math.max(0, Math.min(100, Math.floor(job.progressPercent))) : 100;

  return (
    <DialogShell
      open={isOpen}
      labelledBy={ready ? "sr-ready-title" : "sr-prep-title"}
      width="sm"
      onClose={onClose}
    >
      {!ready && job ? (
        <div className="p-5">
          <div className="flex gap-5">
            <div className="relative aspect-[2/3] w-[88px] shrink-0 overflow-hidden rounded-lg border border-white/10 bg-[#1A1A1C]">
              {posterUrl ? (
                <TitleArtwork src={posterUrl} title={job.title} layout="poster" />
              ) : (
                <div className="flex h-full w-full items-center justify-center font-mono text-[32px] font-bold text-[#737373]" aria-hidden="true">
                  {job.title.charAt(0).toUpperCase()}
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#A8A8A8]">
                Preparing
              </p>
              <h3 id="sr-prep-title" className="mt-1 truncate text-[18px] font-bold leading-[1.25] tracking-[-0.01em] text-white">
                {job.title}
              </h3>
            </div>
            <button
              type="button"
              autoFocus
              aria-label="Close"
              onClick={onClose}
              className="sr-focusable -mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-400 transition hover:bg-white/[0.08] hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <div className="mt-4">
            <ProgressRule
              fraction={percent / 100}
              label="Preparation progress"
              valuetext={`${percent} percent`}
              tone="neutral"
              height={6}
            />
          </div>
          <p className="mt-3 text-[13px] text-[#737373]">You can keep browsing.</p>
          <button
            type="button"
            onClick={onClose}
            className="sr-focusable mt-4 h-11 w-full rounded-[10px] border border-white/[0.12] bg-white/[0.10] text-[15px] font-semibold text-white transition hover:bg-white/[0.16]"
          >
            Close
          </button>
        </div>
      ) : finishedAsset ? (
        <div className="p-5">
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-white">
            Ready to watch
          </p>
          <h3 id="sr-ready-title" className="mt-1 truncate text-[18px] font-bold text-white">
            {finishedAsset.title}
          </h3>
          <p className="mt-1 text-sm text-[#D4D4D4]">Ready to play.</p>
          <Link
            href={hrefForWatch(finishedAsset.id)}
            autoFocus
            onClick={onClose}
            aria-label={`Play ${finishedAsset.title}`}
            className="sr-focusable mt-4 flex h-11 w-full items-center justify-center gap-2.5 rounded-[10px] bg-white text-base font-bold text-black transition hover:bg-[#E8E8E8]"
          >
            <Play className="h-[18px] w-[18px] fill-black" aria-hidden="true" />
            Play
          </Link>
        </div>
      ) : null}
    </DialogShell>
  );
}

interface UnavailableDialogProps {
  title: string | null;
  isOpen: boolean;
  onClose: () => void;
}

export function UnavailableDialog({ title, isOpen, onClose }: UnavailableDialogProps) {
  if (!title) return null;
  return (
    <DialogShell open={isOpen} labelledBy="sr-unavail-title" width="sm" onClose={onClose}>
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
