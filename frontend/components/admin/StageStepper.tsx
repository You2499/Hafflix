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
    <div className="rounded-[14px] border border-[#222222] bg-[#181818] p-5 font-sans">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-sans text-caption-uppercase uppercase text-[#888888]">
            Progress
          </p>
          <h3 className="mt-1 font-sans text-[15px] font-semibold text-white">
            21 steps
          </h3>
        </div>

        <button
          type="button"
          onClick={() => setShowTechnicalDetails((prev) => !prev)}
          className="sr-focusable flex h-9 items-center gap-1.5 rounded-[8px] border border-[#333333] bg-[#222222] px-2.5 font-sans text-xs text-[#A8A8A8] transition-colors duration-150 ease-out hover:text-white"
        >
          <span>{showTechnicalDetails ? "Simple" : "Details"}</span>
          {showTechnicalDetails ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>

      <div className="mt-6 space-y-6">
        {PHASES.map((phase) => {
          return (
            <div key={phase.id} className="space-y-2">
              <div className="flex items-center gap-2 font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
                <span className="rounded-[6px] border border-[#333333] bg-[#222222] px-1.5 py-0.5 font-sans text-[10px] text-white">
                  {phase.id}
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
                      className={`rounded-[8px] border bg-[#181818] p-3 transition-colors duration-150 ease-out ${
                        isCurrent
                          ? "border-white"
                          : "border-[#222222]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="tnum shrink-0 font-sans text-[10px] text-[#888888]">
                            #{info.index < 9 ? `0${info.index + 1}` : info.index + 1}
                          </span>
                          <span className="truncate font-sans text-xs font-medium text-white">
                            {info.title}
                          </span>
                        </div>

                        {isPassed ? (
                          <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#33D17A]/10 text-[#33D17A]">
                            <Check className="h-3 w-3" />
                          </div>
                        ) : isCurrent ? (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-[6px] bg-[#222222] px-1.5 py-0.5 font-sans text-[10px] font-semibold uppercase text-white">
                            <span className="h-1.5 w-1.5 rounded-full bg-white" />
                            Current
                          </span>
                        ) : isFailed ? (
                          <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#FF4D4D]/10 text-[#FF5C5C]">
                            <AlertCircle className="h-3 w-3" />
                          </div>
                        ) : (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-[#333333]" />
                        )}
                      </div>

                      <p className="mt-1.5 line-clamp-2 font-sans text-[11px] leading-relaxed text-[#A8A8A8]">
                        {showTechnicalDetails ? info.technicalDetails : info.descriptor}
                      </p>

                      {isCurrent ? (
                        <div className="space-y-1 pt-1">
                          <div className="tnum flex items-center justify-between font-sans text-[10px] text-white">
                            <span>Current</span>
                            <span>{Math.round(clampedProgress)}%</span>
                          </div>
                          <div className="h-1 w-full overflow-hidden rounded-[4px] bg-[#222222]">
                            <div
                              className="h-full w-full origin-left bg-white transition-transform duration-150 ease-linear"
                              style={{ transform: `scaleX(${clampedProgress / 100})` }}
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="tnum mt-1 flex items-center justify-between font-sans text-[10px] text-[#888888]">
                          <span>{stgName}</span>
                          {record?.duration_seconds ? (
                            <span>{formatDuration(record.duration_seconds)}</span>
                          ) : isPassed ? (
                            <span className="text-[#33D17A]">Done</span>
                          ) : (
                            <span>Waiting</span>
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
