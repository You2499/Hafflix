"use client";

import React, { memo } from "react";
import Link from "next/link";
import { Film, Terminal, Zap, Clock, Gauge, ArrowRight } from "lucide-react";
import type { ProcessingJobCard } from "@/types/v3";
import { getStageInfo, getStageDescriptor, getStageTitle } from "@/lib/stage-descriptors";
import { formatDuration, formatFps, formatSpeed, formatVmaf } from "@/lib/formatters";

export const MasteringTelemetryBanner = memo(function MasteringTelemetryBanner({
  job,
}: {
  job: ProcessingJobCard;
}) {
  const stageInfo = getStageInfo(job.currentStage);
  const stageDescriptor = getStageDescriptor(job.currentStage);
  const stageTitle = getStageTitle(job.currentStage);
  const metrics = job.metrics;

  const stagePercent = metrics?.stage_percent ?? 0;
  const overallPercent = Math.max(0, Math.min(100, Math.round(job.progressPercent)));

  const speed = metrics?.speed;
  const fps = metrics?.fps;
  const rendition = metrics?.rendition;
  const renditionIdx = metrics?.rendition_index;
  const renditionTotal = metrics?.rendition_total;
  const vmaf = metrics?.vmaf;

  return (
    <section className="relative w-full border-b border-architectural-subtle bg-surface px-4 py-8 sm:px-6 md:py-10 lg:px-10">
      <div className="mx-auto max-w-[1440px]">
        {/* Top Rail: Active Job Banner Header */}
        <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-4 sm:gap-6">
            {/* Theatrical Mini Poster / Aperture Icon Frame */}
            <div className="hidden sm:flex h-24 w-16 shrink-0 items-center justify-center rounded border border-architectural-subtle bg-card text-text-tertiary shadow-inner">
              <Film className="h-8 w-8 text-status-active-light/80" />
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="badge-active rounded px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider">
                  Mastering in Progress
                </span>
                <span className="font-mono text-xs text-text-tertiary tabular-nums">
                  Stage {stageInfo.index + 1} of 21 · {stageInfo.phase}
                </span>
              </div>

              <h1 className="text-2xl sm:text-3xl font-semibold tracking-display text-white">
                {job.title}
              </h1>

              {/* Plain-English Non-Technical Descriptor */}
              <p className="max-w-2xl text-xs sm:text-sm leading-relaxed text-text-secondary">
                <strong className="text-white font-medium">{stageTitle}:</strong> {stageDescriptor}
              </p>
            </div>
          </div>

          {/* Action Button: Inspect Live Telemetry */}
          <div className="flex shrink-0 items-center gap-3">
            <Link
              href={`/admin?tab=processing&jobId=${job.id}`}
              className="flex items-center gap-2 rounded border border-status-active-border bg-status-active px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-status-active-light shadow-md"
            >
              <Terminal className="h-4 w-4" />
              <span>Inspect Live Telemetry</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        {/* Dual-Rail Progress System */}
        <div className="mt-8 space-y-4 rounded-card border border-architectural-subtle bg-card p-4 sm:p-5 shadow-xl">
          {/* Master Progress Rail */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-mono uppercase tracking-wider text-text-secondary text-[11px]">
                Master Pipeline Progress
              </span>
              <span className="font-mono font-semibold text-white tabular-nums">
                {overallPercent}%
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded bg-obsidian">
              <div
                className="h-full w-full bg-status-completed origin-left will-change-transform transition-transform duration-100 ease-linear"
                style={{ transform: `scaleX(${overallPercent / 100})` }}
              />
            </div>
          </div>

          {/* Active Stage Sub-Rail */}
          <div className="space-y-1.5 border-t border-architectural-subtle pt-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-mono text-text-secondary text-[11px]">
                Active Stage: <strong className="text-text-primary">{stageTitle}</strong>
                {rendition && (
                  <span className="ml-2 font-mono text-text-tertiary">
                    ({rendition} {renditionIdx && renditionTotal ? `[${renditionIdx}/${renditionTotal}]` : ""})
                  </span>
                )}
              </span>
              <span className="font-mono font-semibold text-status-active-text tabular-nums">
                {Math.round(stagePercent)}%
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded bg-obsidian">
              <div
                className="h-full w-full bg-status-active origin-left will-change-transform transition-transform duration-100 ease-linear"
                style={{ transform: `scaleX(${Math.max(0, Math.min(100, stagePercent)) / 100})` }}
              />
            </div>
          </div>

          {/* Telemetry Metrics Ribbon */}
          <div className="grid grid-cols-2 gap-3 border-t border-architectural-subtle pt-3 sm:grid-cols-4 lg:grid-cols-5">
            {/* Velocity / Speed */}
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-text-tertiary">
                <Gauge className="h-3 w-3" /> Transcode Speed
              </div>
              <div className="font-mono text-sm font-semibold text-white tabular-nums">
                {speed
                  ? speed.includes("sc/s") || speed.includes("fps")
                    ? speed
                    : formatSpeed(speed)
                  : "M2 Hardware"}
              </div>
            </div>

            {/* Instantaneous FPS */}
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-text-tertiary">
                <Zap className="h-3 w-3" /> Frame Rate
              </div>
              <div className="font-mono text-sm font-semibold text-white tabular-nums">
                {fps ? formatFps(fps) : "Real-time"}
              </div>
            </div>

            {/* Dynamic Countdown ETA */}
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-text-tertiary">
                <Clock className="h-3 w-3" /> Dynamic ETA
              </div>
              <div className="font-mono text-sm font-semibold text-status-active-text tabular-nums">
                {formatDuration((job.etaSeconds != null && job.etaSeconds > 0) ? job.etaSeconds : (metrics?.eta_seconds ?? null))}
              </div>
            </div>

            {/* Elapsed Time */}
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-text-tertiary">
                <Clock className="h-3 w-3" /> Time Elapsed
              </div>
              <div className="font-mono text-sm font-semibold text-text-secondary tabular-nums">
                {formatDuration(job.elapsedSeconds)}
              </div>
            </div>

            {/* VMAF Score (if in quality search or video) */}
            <div className="space-y-0.5 col-span-2 sm:col-span-1">
              <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-text-tertiary">
                Quality Metric
              </div>
              <div className="font-mono text-sm font-semibold text-status-completed-light tabular-nums">
                {formatVmaf(vmaf)}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
});
