"use client";

import React, { memo, useEffect, useRef, useState } from "react";
import { Activity, Clock, Cpu, Gauge, Zap, CheckCircle2 } from "lucide-react";
import type { TelemetryMetrics } from "@/types/v3";
import { getStageTitle } from "@/lib/stage-descriptors";
import { formatBitrate, formatDuration, formatFps, formatSpeed } from "@/lib/formatters";

interface MetricsHUDProps {
  metrics: TelemetryMetrics | null;
  etaSeconds: number | null;
  elapsedSeconds?: number | null;
  currentStage: string;
  status: string;
}

export const MetricsHUD: React.FC<MetricsHUDProps> = memo(function MetricsHUD({
  metrics,
  etaSeconds,
  elapsedSeconds,
  currentStage,
  status,
}) {
  const isRunning = status === "RUNNING";
  const isQualitySearch = currentStage === "QUALITY_SEARCH";
  const isComplexity = currentStage === "COMPLEXITY";
  const isThumbnails = currentStage === "THUMBNAILS";
  const isAudioDelivery = currentStage === "AUDIO_DELIVERY";
  const isPackage = currentStage === "PACKAGE";
  const isTrickplay = currentStage === "TRICKPLAY";
  const isQc = currentStage === "QC";
  const isBrowserQc = currentStage === "BROWSER_QUALIFICATION";

  const rawSpeed = metrics?.speed;
  const isCustomSpeedStr = !!(
    rawSpeed &&
    (rawSpeed.includes("sc/s") ||
      rawSpeed.includes("fps") ||
      rawSpeed.includes("frag/s") ||
      rawSpeed.includes("seg/s") ||
      rawSpeed === "Resume" ||
      rawSpeed === "Done" ||
      rawSpeed === "Live" ||
      rawSpeed === "Compliant" ||
      rawSpeed === "Verified" ||
      rawSpeed === "Qualified")
  );
  const speedStr = isCustomSpeedStr ? rawSpeed : formatSpeed(rawSpeed ?? (isRunning ? "1.00x" : null));
  const speedFloat = isCustomSpeedStr ? 2.0 : parseFloat(speedStr.replace("x", "")) || 1.0;

  // Damped speed: with parallel encodes the latest log flips between rungs
  // every second — EWMA keeps the readout steady without hiding trends.
  const speedEmaRef = useRef<number | null>(null);
  const [smoothSpeed, setSmoothSpeed] = useState(speedFloat);
  useEffect(() => {
    if (isCustomSpeedStr) return;
    setSmoothSpeed((prev) => {
      const base = speedEmaRef.current ?? prev;
      const next = base + 0.35 * (speedFloat - base);
      speedEmaRef.current = next;
      return next;
    });
  }, [speedFloat, isCustomSpeedStr]);
  const displaySpeedFloat = isCustomSpeedStr ? speedFloat : smoothSpeed;

  const effectiveElapsed = elapsedSeconds ?? (isRunning ? metrics?.elapsed_seconds : null) ?? null;
  const rawEta = isRunning
    ? ((metrics?.eta_seconds != null && metrics.eta_seconds > 0)
        ? metrics.eta_seconds
        : (etaSeconds && etaSeconds > 0)
        ? etaSeconds
        : (metrics?.eta_seconds ?? null))
    : null;

  // Damped ETA: raw ETA divides by tiny progress early on and whipsaws.
  // EWMA + per-update clamp (±30%) keeps it monotonic-ish and readable.
  const etaEmaRef = useRef<number | null>(null);
  const [smoothEta, setSmoothEta] = useState<number | null>(rawEta);
  useEffect(() => {
    if (rawEta == null) {
      setSmoothEta(null);
      etaEmaRef.current = null;
      return;
    }
    setSmoothEta((prev) => {
      const base = etaEmaRef.current ?? prev ?? rawEta;
      const blended = base + 0.3 * (rawEta - base);
      const clamped = Math.max(base * 0.7, Math.min(base * 1.3, blended));
      const next = Math.max(0, Math.round(clamped));
      etaEmaRef.current = next;
      return next;
    });
  }, [rawEta]);
  const effectiveEta = smoothEta;

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
      {/* 1. Quality & Throughput */}
      <div className="card-architectural p-4 flex flex-col justify-between">
        <div className="flex items-center justify-between text-text-tertiary">
          <span className="font-sans tnum text-[11px] font-semibold uppercase tracking-[0.08em]">
            {isQualitySearch
              ? "VMAF Optimization"
              : isComplexity
              ? "Analysis Rate"
              : isThumbnails
              ? "Extraction Rate"
              : isAudioDelivery
              ? "Audio Delivery"
              : isPackage
              ? "CMAF Packaging"
              : isTrickplay
              ? "Trickplay Speed"
              : isQc
              ? "Deep QC Rate"
              : isBrowserQc
              ? "Playback Harness"
              : "Speed"}
          </span>
          {isQualitySearch ? <CheckCircle2 className="h-4 w-4 text-[#33D17A]" /> : <Gauge className="h-4 w-4 text-[#888888]" />}
        </div>
        <div className="mt-2 flex items-baseline gap-2">
          {isQualitySearch ? (
            <>
              <span className="font-sans tnum text-2xl font-semibold text-status-completed tabular-nums">
                {metrics?.vmaf != null ? metrics.vmaf.toFixed(1) : "90.0"}
              </span>
              <span className="font-sans tnum text-xs text-text-tertiary">/ 100 VMAF</span>
            </>
          ) : (
            <>
              <span
                className={`font-sans tnum text-2xl font-semibold tabular-nums ${
                  !isRunning
                    ? "text-text-secondary"
                    : displaySpeedFloat >= 2.0
                    ? "text-status-completed"
                    : displaySpeedFloat >= 1.0
                    ? "text-white"
                    : "text-text-secondary"
                }`}
              >
                {isCustomSpeedStr ? speedStr : `${displaySpeedFloat.toFixed(2)}x`}
              </span>
              {metrics?.fps && !isCustomSpeedStr ? (
                <span className="font-sans tnum text-xs text-text-tertiary tabular-nums">
                  {formatFps(metrics.fps)}
                </span>
              ) : null}
            </>
          )}
        </div>
        <p className="mt-1 text-[11px] text-text-secondary truncate font-sans tnum">
          {isQualitySearch
            ? metrics?.bitrate_kbps
              ? `Testing worst @ ${formatBitrate(metrics.bitrate_kbps)}`
              : "Worst-case bisection (7 slices)"
            : isComplexity
            ? "Spatial & motion analysis"
            : isThumbnails
            ? "WebP sprite generation"
            : isRunning && displaySpeedFloat >= 1.0
            ? "—"
            : isRunning
            ? "—"
            : "—"}
        </p>
      </div>

      {/* 2. Honest Elapsed & Time left */}
      <div className="card-architectural p-4 flex flex-col justify-between">
        <div className="flex items-center justify-between text-text-tertiary">
          <span className="font-sans tnum text-[11px] font-semibold uppercase tracking-[0.08em]">Time left</span>
          <Clock className="h-4 w-4 text-[#888888]" />
        </div>
        <div className="mt-2 flex items-baseline gap-2">
          <span className="font-sans tnum text-2xl font-semibold text-white tabular-nums">
            {isRunning ? formatDuration(effectiveEta) : status === "COMPLETED" ? "Completed" : "--"}
          </span>
          {isRunning && effectiveEta !== null && (
            <span className="font-sans tnum text-xs text-white tabular-nums">remaining</span>
          )}
        </div>
        <p className="mt-1 text-[11px] text-text-secondary truncate font-sans tnum tabular-nums">
          Elapsed: {formatDuration(effectiveElapsed)} · Stage: {getStageTitle(currentStage)}
        </p>
      </div>

      {/* 3. Engine Acceleration & Active Rendition */}
      <div className="card-architectural p-4 flex flex-col justify-between">
        <div className="flex items-center justify-between text-text-tertiary">
          <span className="font-sans tnum text-[11px] font-semibold uppercase tracking-[0.08em]">Engine</span>
          <Cpu className="h-4 w-4 text-[#888888]" />
        </div>
        <div className="mt-2 flex items-center gap-1.5">
          <Zap className="h-4 w-4 text-white shrink-0" />
          <span className="font-semibold text-sm text-white truncate">
            {isComplexity
              ? "OpenCV SIMD / Accelerate"
              : isThumbnails
              ? "Pillow WebP / NEON"
              : isPackage
              ? "Shaka fMP4 Packager"
              : isTrickplay
              ? "FFmpeg I-Frame Engine"
              : isBrowserQc
              ? "Chromium MSE Test Runner"
              : "M2 VideoToolbox"}
          </span>
        </div>
        <p className="mt-1 text-[11px] text-text-secondary truncate font-sans tnum">
          {metrics?.stream
            ? `${metrics.stream} (${metrics.stream_index ?? 1}/${metrics.stream_total ?? 1})`
            : metrics?.rendition
            ? `${metrics.rendition}${
                metrics?.rendition_index && metrics?.rendition_total
                  ? ` (${metrics.rendition_index}/${metrics.rendition_total})`
                  : ""
              }`
            : isComplexity && metrics?.scene
            ? `Scene ${metrics.scene}`
            : isThumbnails && metrics?.sheet
            ? `Sprite Sheet ${metrics.sheet}`
            : isPackage && metrics?.fragments != null
            ? `Fragments: ${Number(metrics.fragments).toLocaleString()} / ${Number(metrics.fragments_total ?? 0).toLocaleString()}`
            : isTrickplay && metrics?.frame != null
            ? `Segment: ${Number(metrics.frame).toLocaleString()} / ${Number(metrics.frames_total ?? 0).toLocaleString()}`
            : isBrowserQc && metrics?.family
            ? `Family: ${metrics.family}`
            : "Ready"}
        </p>
      </div>

      {/* 4. Stream Telemetry & Progress */}
      <div className="card-architectural p-4 flex flex-col justify-between">
        <div className="flex items-center justify-between text-text-tertiary">
          <span className="font-sans tnum text-[11px] font-semibold uppercase tracking-[0.08em]">
            {isComplexity
              ? "Motion & Detail"
              : isThumbnails
              ? "Sprite Frame"
              : isPackage
              ? "fMP4 Fragments"
              : isTrickplay
              ? "Trickplay Segment"
              : "Active Telemetry"}
          </span>
          <Activity className="h-4 w-4 text-[#888888]" />
        </div>
        <div className="mt-2 flex items-baseline gap-2">
          <span className="font-sans tnum text-xl font-semibold text-white truncate tabular-nums">
            {isComplexity && metrics?.motion_score != null
              ? `M: ${metrics.motion_score.toFixed(2)} · D: ${(metrics.detail_score ?? 0).toFixed(2)}`
              : isThumbnails && metrics?.frame
              ? `Frame #${metrics.frame.toLocaleString()}`
              : isPackage && metrics?.fragments != null
              ? `${Number(metrics.fragments).toLocaleString()} frags`
              : isTrickplay && metrics?.frame != null
              ? `Seg #${Number(metrics.frame).toLocaleString()}`
              : metrics?.bitrate_kbps
              ? formatBitrate(metrics.bitrate_kbps)
              : metrics?.time || "--"}
          </span>
          {isThumbnails && metrics?.frames_total ? (
            <span className="font-sans tnum text-xs text-text-tertiary tabular-nums">
              / {metrics.frames_total}
            </span>
          ) : isPackage && metrics?.fragments_total ? (
            <span className="font-sans tnum text-xs text-text-tertiary tabular-nums">
              / {Number(metrics.fragments_total).toLocaleString()}
            </span>
          ) : isTrickplay && metrics?.frames_total ? (
            <span className="font-sans tnum text-xs text-text-tertiary tabular-nums">
              / {Number(metrics.frames_total).toLocaleString()}
            </span>
          ) : null}
        </div>
        <p className="mt-1 text-[11px] text-text-secondary truncate font-sans tnum tabular-nums">
          {metrics?.step ||
            (metrics?.frame ? `Frame #${metrics.frame.toLocaleString()}` : "—")}
        </p>
      </div>
    </div>
  );
});
