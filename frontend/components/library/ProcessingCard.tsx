"use client";

import Link from "next/link";
import { Terminal, Clock } from "lucide-react";
import type { ProcessingJobCard } from "@/types/v3";
import { getStageTitle, getStageDescriptor } from "@/lib/stage-descriptors";
import { formatDuration } from "@/lib/formatters";

export function ProcessingCard({ job }: { job: ProcessingJobCard }) {
  const stageTitle = getStageTitle(job.currentStage);
  const stageDescriptor = getStageDescriptor(job.currentStage);
  const percent = Math.round(job.progressPercent);

  return (
    <Link
      href={`/admin?tab=processing&jobId=${job.id}`}
      className="group card-architectural flex flex-col justify-between p-4 outline-none transition-colors"
    >
      <div className="space-y-3">
        {/* Card Header */}
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-1 overflow-hidden">
            <span className="badge-active inline-block rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wider">
              {stageTitle}
            </span>
            <h3 className="truncate font-semibold text-sm text-white group-hover:text-text-primary">
              {job.title}
            </h3>
          </div>

          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-architectural-subtle bg-surface text-text-tertiary group-hover:text-white">
            <Terminal className="h-3 w-3" />
          </div>
        </div>

        {/* Non-Technical Plain-English Descriptor */}
        <p className="line-clamp-2 text-xs leading-relaxed text-text-secondary">
          {stageDescriptor}
        </p>
      </div>

      {/* Progress & Telemetry */}
      <div className="mt-4 space-y-2 border-t border-architectural-subtle pt-3">
        {/* Progress Bar */}
        <div className="h-1.5 w-full overflow-hidden rounded bg-obsidian">
          <div
            className="h-full w-full bg-status-active origin-left will-change-transform transition-transform duration-100 ease-linear"
            style={{ transform: `scaleX(${Math.max(0, Math.min(100, percent)) / 100})` }}
          />
        </div>

        <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
          <span className="font-semibold text-status-active-text">{percent}%</span>
          <span className="flex items-center gap-1 text-text-tertiary">
            <Clock className="h-3 w-3" />
            {job.etaSeconds ? `ETA ${formatDuration(job.etaSeconds)}` : "Calculating"}
          </span>
        </div>
      </div>
    </Link>
  );
}
