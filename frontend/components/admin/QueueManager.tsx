"use client";

import React from "react";
import { Play, RotateCcw, StopCircle, Trash2 } from "lucide-react";
import type { ProcessingJobCard } from "@/types/v3";

interface QueueManagerProps {
  jobs: ProcessingJobCard[];
  onSelectJob: (jobId: string) => void;
  onCancelJob: (jobId: string) => void;
  onRetryJob: (jobId: string) => void;
  onResumeJob?: (jobId: string, fromStage?: string) => void;
  onClearCompleted: () => void;
}

function formatDurationSeconds(sec: number | null): string {
  if (sec === null || sec <= 0) return "--";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

export const QueueManager: React.FC<QueueManagerProps> = ({
  jobs,
  onSelectJob,
  onCancelJob,
  onRetryJob,
  onResumeJob,
  onClearCompleted,
}) => {
  const hasCompleted = jobs.some((j) => j.status === "COMPLETED");

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="font-semibold text-lg text-white">Execution Queue & Jobs</h3>
          <p className="text-xs text-cinema-muted">
            Track background hardware pipeline tasks, review failed checkpoints, and resume execution.
          </p>
        </div>
        {hasCompleted && (
          <button
            type="button"
            onClick={onClearCompleted}
            className="flex items-center gap-1.5 rounded-lg border border-cinema-border bg-cinema-black px-3 py-1.5 text-xs font-medium text-cinema-muted hover:text-white transition"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Clear Completed</span>
          </button>
        )}
      </div>

      {jobs.length === 0 ? (
        <div className="rounded-xl border border-cinema-border bg-cinema-surface/40 p-12 text-center text-cinema-muted">
          No pipeline jobs currently in queue.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-cinema-border bg-cinema-surface">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-cinema-border bg-cinema-black/60 font-mono uppercase text-cinema-muted">
              <tr>
                <th className="px-4 py-3">Movie Title</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Current Stage</th>
                <th className="px-4 py-3">Progress</th>
                <th className="px-4 py-3">ETA</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-cinema-border/60">
              {jobs.map((job) => {
                const isRunning = job.status === "RUNNING";
                const isFailed = job.status === "FAILED" || job.status === "CANCELLED";
                const isDone = job.status === "COMPLETED";

                return (
                  <tr
                    key={job.id}
                    onClick={() => onSelectJob(job.id)}
                    className="cursor-pointer hover:bg-cinema-elevated/60 transition group"
                  >
                    <td className="px-4 py-3.5">
                      <span className="font-semibold text-white group-hover:text-status-running transition">
                        {job.title}
                      </span>
                      <p className="font-mono text-[10px] text-cinema-muted">
                        {job.id}
                      </p>
                    </td>

                    <td className="px-4 py-3.5">
                      <span
                        className={`rounded px-2 py-0.5 font-mono text-[11px] font-semibold uppercase ${
                          isDone
                            ? "badge-completed"
                            : isFailed
                            ? "badge-failed"
                            : isRunning
                            ? "badge-active"
                            : "badge-pending"
                        }`}
                      >
                        {job.status}
                      </span>
                    </td>

                    <td className="px-4 py-3.5 font-mono text-xs text-white">
                      {job.currentStage}
                    </td>

                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 w-20 overflow-hidden rounded-full bg-cinema-black border border-cinema-border">
                          <div
                            className={`h-full ${
                              isFailed
                                ? "bg-status-error"
                                : isDone
                                ? "bg-status-success"
                                : "bg-status-running"
                            }`}
                            style={{ width: `${Math.min(100, Math.max(0, job.progressPercent))}%` }}
                          />
                        </div>
                        <span className="font-mono text-[11px] text-cinema-muted">
                          {job.progressPercent.toFixed(0)}%
                        </span>
                      </div>
                    </td>

                    <td className="px-4 py-3.5 font-mono text-xs text-cinema-muted">
                      {isRunning ? formatDurationSeconds(job.etaSeconds) : isDone ? "Done" : "--"}
                    </td>

                    <td className="px-4 py-3.5 text-right">
                      <div className="flex items-center justify-end gap-2" onClick={(e) => e.stopPropagation()}>
                        {job.status === "QUEUED" && (
                          <button
                            type="button"
                            onClick={() => (onResumeJob ? onResumeJob(job.id) : onRetryJob(job.id))}
                            className="flex items-center gap-1 rounded border border-status-running/40 bg-status-running/10 px-2.5 py-1 text-xs font-medium text-status-running hover:bg-status-running/20 transition"
                          >
                            <Play className="h-3 w-3 fill-status-running" />
                            <span>Resume</span>
                          </button>
                        )}

                        {isRunning && (
                          <button
                            type="button"
                            onClick={() => onCancelJob(job.id)}
                            className="flex items-center gap-1 rounded border border-status-error/40 px-2.5 py-1 text-xs font-medium text-status-error hover:bg-status-error/10 transition"
                          >
                            <StopCircle className="h-3 w-3" />
                            <span>Cancel</span>
                          </button>
                        )}

                        {isFailed && (
                          <button
                            type="button"
                            onClick={() => (onResumeJob ? onResumeJob(job.id) : onRetryJob(job.id))}
                            className="flex items-center gap-1 rounded border border-status-running/40 px-2.5 py-1 text-xs font-medium text-status-running hover:bg-status-running/10 transition"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>Retry</span>
                          </button>
                        )}

                        {isDone && job.playable && (
                          <a
                            href={`/watch/${job.assetId}`}
                            className="flex items-center gap-1 rounded bg-white px-2.5 py-1 text-xs font-semibold text-cinema-black hover:bg-zinc-200 transition"
                          >
                            <Play className="h-3 w-3 fill-cinema-black" />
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
