"use client";

import React, { memo, useMemo, useState } from "react";
import { Check, AlertCircle, ChevronDown, ChevronUp } from "lucide-react";
import type { JobStageRecord } from "@/types/v3";
import { ALL_STAGES, PHASES, STAGE_METADATA } from "@/lib/stage-descriptors";
import { formatDuration } from "@/lib/formatters";

interface StageStepperProps {
  currentStage: string;
  progressPercent: number;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
  stages?: JobStageRecord[];
}

export const StageStepper: React.FC<StageStepperProps> = memo(function StageStepper({
  currentStage,
  progressPercent,
  status,
  stages = [],
}) {
  const [showTechnicalDetails, setShowTechnicalDetails] = useState(false);

  // Map database stage records by stage name
  const stageRecordMap = useMemo(() => {
    const map = new Map<string, JobStageRecord>();
    for (const record of stages) {
      map.set(record.stage.toUpperCase(), record);
    }
    return map;
  }, [stages]);

  const currentIdx = ALL_STAGES.indexOf(currentStage.toUpperCase() as (typeof ALL_STAGES)[number]);
  const isJobCompleted = status === "COMPLETED";

  return (
    <div className="card-architectural p-5 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-architectural-subtle pb-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs font-semibold uppercase tracking-wider text-text-tertiary">
              Pipeline Execution DAG
            </span>
            <span className="badge-active rounded px-1.5 py-0.2 font-mono text-[10px] tabular-nums">
              21 Stages
            </span>
          </div>
          <h3 className="mt-1 text-base font-semibold tracking-display text-white">
            Sequential Processing Matrix
          </h3>
        </div>

        <button
          type="button"
          onClick={() => setShowTechnicalDetails((prev) => !prev)}
          className="flex items-center gap-1.5 rounded border border-architectural-subtle bg-surface px-2.5 py-1 font-mono text-xs text-text-secondary transition-colors hover:border-architectural-hover hover:text-white"
        >
          <span>{showTechnicalDetails ? "Simplified View" : "Technical Specs"}</span>
          {showTechnicalDetails ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* 6-Phase DAG Matrix */}
      <div className="space-y-6">
        {PHASES.map((phase) => {
          return (
            <div key={phase.id} className="space-y-2">
              <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-text-tertiary">
                <span className="rounded border border-architectural-subtle bg-surface px-1.5 py-0.5 text-[9px] font-semibold text-white">
                  Phase {phase.id}
                </span>
                <span>{phase.name}</span>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {phase.stages.map((stgName) => {
                  const info = STAGE_METADATA[stgName as keyof typeof STAGE_METADATA];
                  const record = stageRecordMap.get(stgName);
                  const isCurrent = currentStage.toUpperCase() === stgName;
                  const isPassed =
                    isJobCompleted ||
                    record?.status === "COMPLETED" ||
                    (currentIdx > -1 && info.index < currentIdx);
                  const isFailed = record?.status === "FAILED";
                  const stageProgress = record?.progress_percent ?? (isCurrent ? progressPercent : 0);
                  const clampedProgress = Math.max(0, Math.min(100, stageProgress));

                  return (
                    <div
                      key={stgName}
                      className={`card-architectural p-3 space-y-2 transition-colors ${
                        isCurrent
                          ? "border-status-active-border bg-status-active-bg/30 ring-1 ring-status-active-border/40"
                          : isPassed
                          ? "border-architectural-subtle bg-surface"
                          : "border-architectural-subtle/50 bg-surface/50 opacity-60"
                      }`}
                    >
                      {/* Top Row: Index, Name, Status Pill */}
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-mono text-[10px] text-text-tertiary tabular-nums shrink-0">
                            #{info.index < 9 ? `0${info.index + 1}` : info.index + 1}
                          </span>
                          <span className="truncate font-medium text-xs text-white">
                            {info.title}
                          </span>
                        </div>

                        {isPassed ? (
                          <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-status-completed-bg text-status-completed-light border border-status-completed-border shadow-sm">
                            <Check className="h-3 w-3" />
                          </div>
                        ) : isCurrent ? (
                          <span className="badge-active rounded px-1.5 py-0.2 font-mono text-[9px] font-semibold uppercase tracking-wider shrink-0 shadow-sm">
                            Active
                          </span>
                        ) : isFailed ? (
                          <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-status-failed-bg text-status-failed-light border border-status-failed-border shadow-sm">
                            <AlertCircle className="h-3 w-3" />
                          </div>
                        ) : (
                          <span className="h-2 w-2 rounded-full bg-text-tertiary shrink-0" />
                        )}
                      </div>

                      {/* Plain-English Non-Technical Descriptor */}
                      <p className="text-[11px] leading-relaxed text-text-secondary line-clamp-2">
                        {showTechnicalDetails ? info.technicalDetails : info.descriptor}
                      </p>

                      {/* Progress Bar with hardware-accelerated GPU scaleX transform */}
                      {isCurrent ? (
                        <div className="space-y-1 pt-1">
                          <div className="flex items-center justify-between font-mono text-[10px] text-status-active-text tabular-nums">
                            <span>In Progress</span>
                            <span>{Math.round(clampedProgress)}%</span>
                          </div>
                          <div className="h-1 w-full overflow-hidden rounded bg-obsidian">
                            <div
                              className="h-full w-full bg-status-active origin-left will-change-transform transition-transform duration-100 ease-linear"
                              style={{ transform: `scaleX(${clampedProgress / 100})` }}
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between border-t border-architectural-subtle pt-1.5 font-mono text-[10px] text-text-tertiary tabular-nums">
                          <span>{stgName}</span>
                          {record?.duration_seconds ? (
                            <span>{formatDuration(record.duration_seconds)}</span>
                          ) : isPassed ? (
                            <span className="text-status-completed-light">PASSED</span>
                          ) : (
                            <span>STAGED</span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});
