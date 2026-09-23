"use client";

import React, { memo } from "react";
import Link from "next/link";
import { Play, RotateCcw, StopCircle, Terminal } from "lucide-react";
import { StageStepper } from "./StageStepper";
import { MetricsHUD } from "./MetricsHUD";
import { LiveTerminalConsole } from "./LiveTerminalConsole";
import { RenditionLadderMonitor } from "./RenditionLadderMonitor";
import type { LogEntry } from "@/hooks/useJobLogs";
import type { JobStageRecord, ProcessingJobCard, TelemetryMetrics } from "@/types/v3";

interface LiveProcessingDashboardProps {
  activeJob: ProcessingJobCard | null;
  jobs: ProcessingJobCard[];
  stages?: JobStageRecord[];
  onSelectJob: (jobId: string) => void;
  logs: LogEntry[];
  metrics: TelemetryMetrics | null;
  isStreamPaused: boolean;
  onTogglePause: () => void;
  onClearLogs: () => void;
  onCancelJob: (jobId: string) => void;
  onRetryJob: (jobId: string) => void;
  onResumeJob?: (jobId: string, fromStage?: string) => void;
}

export const LiveProcessingDashboard: React.FC<LiveProcessingDashboardProps> = memo(function LiveProcessingDashboard({
  activeJob,
  jobs,
  stages = [],
  onSelectJob,
  logs,
  metrics,
  isStreamPaused,
  onTogglePause,
  onClearLogs,
  onCancelJob,
  onRetryJob,
  onResumeJob,
}) {
  if (!activeJob) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-cinema-border bg-cinema-surface/40 p-12 text-center">
        <Terminal className="h-10 w-10 text-cinema-muted/50 mb-3" />
        <h3 className="font-semibold text-lg text-white">No Active Processing Jobs</h3>
        <p className="mt-1 max-w-md text-sm text-cinema-muted">
          Select or drop a movie in the Ingest tab to initiate Apple Silicon hardware encoding and real-time QC.
        </p>
      </div>
    );
  }

  const isRunning = activeJob.status === "RUNNING";
  const isFailed = activeJob.status === "FAILED" || activeJob.status === "CANCELLED";
  const isDone = activeJob.status === "COMPLETED";

  return (
    <div className="space-y-5">
      {/* Active Job Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-xl border border-cinema-border bg-cinema-surface p-5">
        <div>
          <div className="flex items-center gap-3">
            <h2 className="font-semibold text-xl text-white truncate max-w-xl">
              {activeJob.title}
            </h2>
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
              {activeJob.status}
            </span>
          </div>
          <p className="mt-1 font-mono text-xs text-cinema-muted">
            Job ID: {activeJob.id} · Asset ID: {activeJob.assetId}
          </p>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-3">
          {activeJob.status === "QUEUED" && onResumeJob && (
            <button
              type="button"
              onClick={() => onResumeJob(activeJob.id)}
              className="flex items-center gap-1.5 rounded-lg border border-status-running/40 bg-status-running/10 px-4 py-2 text-xs font-semibold text-status-running hover:bg-status-running/20 transition"
            >
              <Play className="h-4 w-4 fill-status-running" />
              <span>Resume Processing</span>
            </button>
          )}

          {isRunning && (
            <button
              type="button"
              onClick={() => onCancelJob(activeJob.id)}
              className="flex items-center gap-1.5 rounded-lg border border-status-error/40 bg-status-error/10 px-4 py-2 text-xs font-semibold text-status-error hover:bg-status-error/20 transition"
            >
              <StopCircle className="h-4 w-4" />
              <span>Cancel Job</span>
            </button>
          )}

          {isFailed && (
            <button
              type="button"
              onClick={() => (onResumeJob ? onResumeJob(activeJob.id) : onRetryJob(activeJob.id))}
              className="flex items-center gap-1.5 rounded-lg border border-status-running/40 bg-status-running/10 px-4 py-2 text-xs font-semibold text-status-running hover:bg-status-running/20 transition"
            >
              <RotateCcw className="h-4 w-4" />
              <span>Resume from Checkpoint</span>
            </button>
          )}

          {isDone && activeJob.playable && (
            <Link
              href={`/watch/${activeJob.assetId}`}
              className="flex items-center gap-1.5 rounded bg-white px-4 py-2 text-xs font-semibold text-obsidian hover:bg-zinc-200 transition-colors"
            >
              <span>Watch Now</span>
            </Link>
          )}

          {/* Job Selector Dropdown if multiple jobs */}
          {jobs.length > 1 && (
            <select
              value={activeJob.id}
              onChange={(e) => onSelectJob(e.target.value)}
              className="rounded-lg border border-cinema-border bg-cinema-black px-3 py-2 font-mono text-xs text-white outline-none focus:border-cinema-muted"
            >
              {jobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.title} [{j.status}]
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* 1. Visual Stage Stepper */}
      <StageStepper
        currentStage={activeJob.currentStage}
        progressPercent={activeJob.progressPercent}
        status={activeJob.status}
        stages={stages}
      />

      {/* 2. Metrics HUD */}
      <MetricsHUD
        metrics={metrics}
        etaSeconds={activeJob.etaSeconds}
        elapsedSeconds={activeJob.elapsedSeconds}
        currentStage={activeJob.currentStage}
        status={activeJob.status}
      />

      {/* 3. Multi-Rendition Ladder Monitor (live per-rung state from logs) */}
      <RenditionLadderMonitor
        jobId={activeJob.id}
        metrics={metrics}
        logs={logs}
        currentStage={activeJob.currentStage}
        status={activeJob.status}
      />

      {/* 4. Live Monospace Terminal */}
      <LiveTerminalConsole
        logs={logs}
        isStreamPaused={isStreamPaused}
        onTogglePause={onTogglePause}
        onClearLogs={onClearLogs}
        jobTitle={activeJob.title}
      />
    </div>
  );
});
