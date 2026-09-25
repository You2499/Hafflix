"use client";

import React from "react";
import type { ProcessingJobCard } from "@/types/v3";
import { RailShell } from "./RailShell";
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
    <RailShell title="Preparing" className="mt-5 sm:mt-6 md:mt-7">
      {jobs.map((job) => (
        <div key={job.id} className="w-[220px] sm:w-[250px] md:w-[270px] lg:w-[280px] shrink-0 snap-start">
          <PreparationTile
            job={job}
            posterUrl={job.posterUrl ?? null}
            onOpen={() => onOpenJob(job)}
          />
        </div>
      ))}
      {failed.map((job) => (
        <div key={job.id} className="w-[220px] sm:w-[250px] md:w-[270px] lg:w-[280px] shrink-0 snap-start">
          <UnavailableTile title={job.title} onOpen={() => onOpenFailed(job.title)} />
        </div>
      ))}
    </RailShell>
  );
}
