"use client";

import React from "react";
import type { ProcessingJobCard } from "@/types/v3";
import { PreparationTile, UnavailableTile } from "./PreparationTile";

interface PreparationRailProps {
  jobs: ProcessingJobCard[];
  failed: ProcessingJobCard[];
  onOpenJob: (job: ProcessingJobCard) => void;
  onOpenFailed: (title: string) => void;
}

export function PreparationRail({ jobs, failed, onOpenJob, onOpenFailed }: PreparationRailProps) {
  if (jobs.length === 0 && failed.length === 0) return null;
  return (
    <section aria-label="Preparing" className="border-t border-white/[0.08] bg-[#060607] py-8">
      <div className="mx-auto max-w-[1440px] px-5 lg:px-16">
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-white/40">
          In the lab
        </p>
        <div className="mt-2 flex items-center gap-3">
          <h2 className="text-xl font-semibold text-white/60">Preparing</h2>
          <span className="rounded-full bg-white/[0.08] px-2 py-0.5 font-mono text-xs tabular-nums text-white/50">
            {jobs.length}
          </span>
        </div>
        <p className="mt-2 max-w-[36ch] text-[13px] text-white/[0.38]">
          Not ready to play yet. Nothing to do.
        </p>
        <div className="mt-6 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-busy="true">
          {jobs.map((job) => (
            <PreparationTile
              key={job.id}
              job={job}
              posterUrl={job.posterUrl ?? null}
              onOpen={() => onOpenJob(job)}
            />
          ))}
          {failed.map((job) => (
            <UnavailableTile key={job.id} title={job.title} onOpen={() => onOpenFailed(job.title)} />
          ))}
        </div>
      </div>
    </section>
  );
}
