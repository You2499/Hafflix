"use client";

import React, { memo } from "react";
import Link from "next/link";
import { Play, RotateCcw, StopCircle } from "lucide-react";
import { StageStepper } from "./StageStepper";
import { Dropdown } from "@/components/primitives/Dropdown";
import { MetricsHUD } from "./MetricsHUD";
import { LiveTerminalConsole } from "./LiveTerminalConsole";
import { RenditionLadderMonitor } from "./RenditionLadderMonitor";
import type { LogEntry } from "@/hooks/useJobLogs";
import type { JobStageRecord, ProcessingJobCard, TelemetryMetrics } from "@/types/v3";

interface LiveProcessingDashboardProps {
  isLoading?: boolean;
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
  isLoading = false,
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
    if (isLoading) {
      return (
        <div
          role="status"
          aria-busy="true"
          aria-label="Loading processing"
          className="space-y-6 font-sans"
        >
          <p className="sr-only">Loading processing…</p>
          <div aria-hidden="true" className="space-y-6">
            <div className="h-[76px] rounded-[14px] border border-[#222222] bg-[#181818]" />
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="h-[110px] rounded-[8px] border border-[#222222] bg-[#181818]" />
              ))}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="h-[100px] rounded-[8px] border border-[#222222] bg-[#181818]" />
              ))}
            </div>
            <div className="h-[380px] rounded-[14px] border border-[#222222] bg-[#000000]" />
          </div>
        </div>
      );
    }
    return (
      <div className="flex flex-col items-center justify-center rounded-[14px] border border-[#222222] bg-[#181818] p-12 text-center font-sans">
        <h3 className="font-sans text-[15px] font-semibold text-white">No jobs running.</h3>
        <p className="mt-1 max-w-md font-sans text-sm text-[#A8A8A8]">
          Ingest a file to start.
        </p>
      </div>
    );
  }

  const isRunning = activeJob.status === "RUNNING";
  const isFailed = activeJob.status === "FAILED" || activeJob.status === "CANCELLED";
  const isDone = activeJob.status === "COMPLETED";

  return (
    <div className="space-y-6 font-sans">
      <div className="flex flex-col justify-between gap-4 rounded-[14px] border border-[#222222] bg-[#181818] p-4 sm:flex-row sm:items-center">
        <div>
          <div className="flex items-center gap-3">
            <h2 className="max-w-xl truncate font-sans text-[15px] font-semibold text-white">
              {activeJob.title}
            </h2>
            <span
              className={`inline-flex items-center gap-1.5 rounded-[6px] px-2 py-0.5 font-sans text-[11px] font-semibold uppercase ${
                isDone
                  ? "bg-[#33D17A]/10 text-[#33D17A]"
                  : isFailed
                  ? "bg-[#FF4D4D]/10 text-[#FF5C5C]"
                  : isRunning
                  ? "bg-white/10 text-white"
                  : "bg-[#222222] text-[#888888]"
              }`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
              {activeJob.status === "COMPLETED" ? "Done" : activeJob.status === "QUEUED" ? "Queued" : activeJob.status === "RUNNING" ? "Running" : activeJob.status === "FAILED" ? "Failed" : activeJob.status}
            </span>
          </div>
          <p className="tnum mt-1 font-sans text-[11px] text-[#888888] font-mono select-all flex flex-wrap items-center gap-x-2 gap-y-1">
            <span><span className="font-sans font-medium text-[#666666]">Job ID: </span>{activeJob.id}</span>
            <span className="text-[#444444] font-sans">·</span>
            <span><span className="font-sans font-medium text-[#666666]">Asset ID: </span>{activeJob.assetId}</span>
          </p>
        </div>

        <div className="flex items-center gap-2">
          {activeJob.status === "QUEUED" && onResumeJob && (
            <button
              type="button"
              onClick={() => onResumeJob(activeJob.id)}
              className="sr-focusable flex h-9 items-center gap-1.5 rounded-[8px] bg-white px-4 font-sans text-[13px] font-semibold text-black transition-colors duration-150 ease-out hover:bg-[#E8E8E8]"
            >
              <Play className="h-4 w-4" />
              <span>Resume</span>
            </button>
          )}

          {isRunning && (
            <button
              type="button"
              onClick={() => onCancelJob(activeJob.id)}
              className="sr-focusable flex h-9 items-center gap-1.5 rounded-[8px] border border-[#FF4D4D]/40 px-4 font-sans text-[13px] font-semibold text-[#FF5C5C] transition-colors duration-150 ease-out hover:bg-[#FF4D4D]/10"
            >
              <StopCircle className="h-4 w-4" />
              <span>Cancel</span>
            </button>
          )}

          {isFailed && (
            <button
              type="button"
              onClick={() => (onResumeJob ? onResumeJob(activeJob.id) : onRetryJob(activeJob.id))}
              className="sr-focusable flex h-9 items-center gap-1.5 rounded-[8px] bg-white px-4 font-sans text-[13px] font-semibold text-black transition-colors duration-150 ease-out hover:bg-[#E8E8E8]"
            >
              <RotateCcw className="h-4 w-4" />
              <span>Retry</span>
            </button>
          )}

          {isDone && activeJob.playable && (
            <Link
              href={`/watch/${activeJob.assetId}`}
              className="sr-focusable flex h-9 items-center rounded-[8px] bg-white px-4 font-sans text-[13px] font-semibold text-black transition-colors duration-150 ease-out hover:bg-[#E8E8E8]"
            >
              <span>Play</span>
            </Link>
          )}

          {jobs.length > 1 && (
            <div className="w-56">
              <Dropdown
                value={activeJob.id}
                onChange={(next) => onSelectJob(next)}
                ariaLabel="Select job"
                options={jobs.map((j) => ({ value: j.id, label: j.title, hint: j.status }))}
              />
            </div>
          )}
        </div>
      </div>

      <StageStepper
        currentStage={activeJob.currentStage}
        status={activeJob.status}
        stages={stages}
      />

      <MetricsHUD
        key={activeJob.id + activeJob.currentStage}
        metrics={metrics}
        etaSeconds={activeJob.etaSeconds}
        elapsedSeconds={activeJob.elapsedSeconds}
        currentStage={activeJob.currentStage}
        status={activeJob.status}
      />

      <RenditionLadderMonitor
        key={[activeJob.id, activeJob.currentStage, stages.find(s => s.stage === activeJob.currentStage)?.started_at].join("/")}
        jobId={activeJob.id}
        metrics={metrics}
        logs={logs}
        currentStage={activeJob.currentStage}
        status={activeJob.status}
      />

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
