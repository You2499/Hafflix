"use client";

import React from "react";
import { Play, RotateCcw, StopCircle, Trash2 } from "lucide-react";
import type { ProcessingJobCard } from "@/types/v3";
import { SkeletonTable } from "@/components/primitives/Skeleton";

interface QueueManagerProps {
  jobs: ProcessingJobCard[];
  onSelectJob: (jobId: string) => void;
  onCancelJob: (jobId: string) => void;
  onRetryJob: (jobId: string) => void;
  onResumeJob?: (jobId: string, fromStage?: string) => void;
  onClearCompleted: () => void;
  isLoading?: boolean;
}

function formatDurationSeconds(sec: number | null): string {
  if (sec === null || sec <= 0) return "--";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

function StatusPill({ status }: { status: string }) {
  const map: Record<string, string> = {
    RUNNING: "bg-white/10 text-white",
    QUEUED: "bg-[#222222] text-[#888888]",
    COMPLETED: "bg-[#33D17A]/10 text-[#33D17A]",
    FAILED: "bg-[#FF4D4D]/10 text-[#FF5C5C]",
    CANCELLED: "bg-[#FF4D4D]/10 text-[#FF5C5C]",
  };
  const cls = map[status] ?? "bg-[#222222] text-[#888888]";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-[6px] px-2 py-0.5 font-sans text-[11px] font-semibold uppercase ${cls}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {status === "QUEUED" ? "Queued" : status === "RUNNING" ? "Running" : status === "COMPLETED" ? "Done" : status === "FAILED" ? "Failed" : status === "CANCELLED" ? "Cancelled" : status}
    </span>
  );
}

export const QueueManager: React.FC<QueueManagerProps> = ({
  jobs,
  onSelectJob,
  onCancelJob,
  onRetryJob,
  onResumeJob,
  onClearCompleted,
  isLoading = false,
}) => {
  const hasCompleted = jobs.some((j) => j.status === "COMPLETED");

  return (
    <div className="space-y-4 font-sans">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="font-sans text-[15px] font-semibold text-white">Queue</h3>
          <p className="font-sans text-xs text-[#A8A8A8]">
            Jobs waiting and running.
          </p>
        </div>
        {hasCompleted && (
          <button
            type="button"
            onClick={onClearCompleted}
            className="sr-focusable flex h-9 items-center gap-1.5 rounded-[8px] border border-[#333333] bg-[#181818] px-3 font-sans text-[13px] font-medium text-[#A8A8A8] transition-colors duration-150 ease-out hover:text-white"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Clear done</span>
          </button>
        )}
      </div>

      {isLoading ? (
        <SkeletonTable rows={6} label="Loading queue" />
      ) : jobs.length === 0 ? (
        <div className="rounded-[14px] border border-[#222222] bg-[#181818] p-12 text-center font-sans text-sm text-[#888888]">
          No jobs in queue.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-[14px] border border-[#222222] bg-[#181818]">
          <table className="w-full min-w-[860px] text-left font-sans text-[13px]">
            <thead>
              <tr className="h-9 border-b border-[#222222] font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
                <th className="px-4 font-medium">Title</th>
                <th className="px-4 font-medium">Status</th>
                <th className="px-4 font-medium">Stage</th>
                <th className="px-4 font-medium">Progress</th>
                <th className="px-4 font-medium">Time left</th>
                <th className="px-4 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((job) => {
                const isRunning = job.status === "RUNNING";
                const isFailed = job.status === "FAILED" || job.status === "CANCELLED";
                const isDone = job.status === "COMPLETED";

                return (
                  <tr
                    key={job.id}
                    onClick={() => onSelectJob(job.id)}
                    className="h-12 cursor-pointer border-b border-[#1A1A1A] transition-colors duration-150 ease-out last:border-0 hover:bg-[#222222]/40"
                  >
                    <td className="px-4">
                      <span className="font-sans text-[13px] font-medium text-white">
                        {job.title}
                      </span>
                      <p className="tnum font-sans text-[11px] text-[#888888] font-mono select-all">
                        <span className="font-sans font-medium text-[#666666]">Job ID: </span>{job.id}
                      </p>
                    </td>

                    <td className="px-4">
                      <StatusPill status={job.status} />
                    </td>

                    <td className="tnum px-4 font-sans text-xs text-[#A8A8A8]">
                      {job.currentStage}
                    </td>

                    <td className="px-4">
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 w-20 overflow-hidden rounded-[4px] bg-[#222222]">
                          <div
                            className={`h-full origin-left ${
                              isFailed
                                ? "bg-[#FF4D4D]"
                                : isDone
                                ? "bg-[#33D17A]"
                                : "bg-white"
                            }`}
                            style={{ transform: `scaleX(${Math.min(100, Math.max(0, job.progressPercent)) / 100})` }}
                          />
                        </div>
                        <span className="tnum font-sans text-[11px] text-[#A8A8A8]">
                          {Math.floor(job.progressPercent)}%
                        </span>
                      </div>
                    </td>

                    <td className="tnum px-4 font-sans text-xs text-[#A8A8A8]">
                      {isRunning ? job.etaSeconds == null ? "Estimating…" : formatDurationSeconds(job.etaSeconds) : isDone ? "Done" : "--"}
                    </td>

                    <td className="px-4 text-right">
                      <div className="flex items-center justify-end gap-2" onClick={(e) => e.stopPropagation()}>
                        {job.status === "QUEUED" && (
                          <button
                            type="button"
                            onClick={() => (onResumeJob ? onResumeJob(job.id) : onRetryJob(job.id))}
                            className="sr-focusable flex h-8 items-center gap-1 rounded-[8px] border border-[#333333] bg-[#222222] px-2.5 font-sans text-xs font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A]"
                          >
                            <Play className="h-3 w-3" />
                            <span>Resume</span>
                          </button>
                        )}

                        {isRunning && (
                          <button
                            type="button"
                            onClick={() => onCancelJob(job.id)}
                            className="sr-focusable flex h-8 items-center gap-1 rounded-[8px] border border-[#FF4D4D]/40 px-2.5 font-sans text-xs font-medium text-[#FF5C5C] transition-colors duration-150 ease-out hover:bg-[#FF4D4D]/10"
                          >
                            <StopCircle className="h-3 w-3" />
                            <span>Cancel</span>
                          </button>
                        )}

                        {isFailed && (
                          <button
                            type="button"
                            onClick={() => (onResumeJob ? onResumeJob(job.id) : onRetryJob(job.id))}
                            className="sr-focusable flex h-8 items-center gap-1 rounded-[8px] border border-[#333333] bg-[#222222] px-2.5 font-sans text-xs font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A]"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>Retry</span>
                          </button>
                        )}

                        {isDone && job.playable && (
                          <a
                            href={`/watch/${job.assetId}`}
                            className="sr-focusable flex h-8 items-center gap-1 rounded-[8px] bg-white px-2.5 font-sans text-xs font-semibold text-black transition-colors duration-150 ease-out hover:bg-[#E8E8E8]"
                          >
                            <Play className="h-3 w-3 fill-black" />
                            <span>Play</span>
                          </a>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
