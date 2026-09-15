"use client";

import React, { useState } from "react";
import { PipelineStatus } from "@/types/admin";
import {
  Play,
  Square,
  Clock,
  Cpu,
  Check,
  Activity,
  Layers,
  RotateCcw,
} from "lucide-react";

interface PipelineMonitorSectionProps {
  status: PipelineStatus;
  isStopping: boolean;
  onStart: (inputFile?: string) => Promise<any>;
  onStop: () => Promise<any>;
}

export const PipelineMonitorSection: React.FC<PipelineMonitorSectionProps> = ({
  status,
  isStopping,
  onStart,
  onStop,
}) => {
  const [isSpawning, setIsSpawning] = useState(false);
  const isRunning = status.state === "RUNNING" || status.state === "STOPPING";
  const isCompleted = status.state === "COMPLETED";
  const canResume =
    !isRunning &&
    !isCompleted &&
    (status.state === "STOPPED" ||
      status.state === "FAILED" ||
      (status.progress > 0 && status.progress < 100) ||
      Boolean(status.current_file));

  const handleStart = async () => {
    setIsSpawning(true);
    try {
      await onStart();
    } finally {
      setIsSpawning(false);
    }
  };

  const dagStages = [
    {
      idx: 0,
      title: "Metadata",
      desc: "Extracts video format information and dominant color palette.",
      keywords: ["metadata", "palette"],
    },
    {
      idx: 1,
      title: "Packaging",
      desc: "Packages video into fragmented MP4 with trickplay I-frame index.",
      keywords: ["packaging", "zero-loss", "remux", "downsample"],
    },
    {
      idx: 2,
      title: "Dialogue Stems",
      desc: "Separates spoken dialogue stems from background audio and soundtrack.",
      keywords: ["stem", "audio", "dialogue"],
    },
    {
      idx: 3,
      title: "Subtitles",
      desc: "Extracts dialogue audio timings and aligns captions word-by-word.",
      keywords: ["subtitle", "alignment", "whisper"],
    },
    {
      idx: 4,
      title: "Keyframing",
      desc: "Generates timeline scrubber thumbnails and WebP sprite sheets.",
      keywords: ["thumbnail", "keyfram", "smart keyframing", "sprite"],
    },
    {
      idx: 5,
      title: "Ambient",
      desc: "Calculates 2 Hz temporal ambient lighting color graph for backlighting.",
      keywords: ["ambient", "color graph"],
    },
  ];

  const packagingSubSteps = [
    { id: "1A", label: "Native Remux", desc: "Zero-loss CMAF bitstream copy" },
    { id: "1B", label: "SI/TI Probe", desc: "ITU-T P.910 dynamic ladder" },
    { id: "1B2", label: "2160p 4K", desc: "M2 VideoToolbox hardware downscale" },
    { id: "1B3", label: "1440p 2K", desc: "M2 VideoToolbox hardware downscale" },
    { id: "1C", label: "1080p FHD", desc: "M2 VideoToolbox hardware downscale" },
    { id: "1D", label: "720p HD", desc: "M2 VideoToolbox hardware downscale" },
    { id: "1E", label: "480p SD", desc: "M2 VideoToolbox hardware downscale" },
    { id: "1F", label: "360p Mobile", desc: "M2 VideoToolbox hardware downscale" },
    { id: "1G", label: "Master Manifest", desc: "RFC 8216 multi-variant ABR playlist" },
  ];
  const packagingOrder = packagingSubSteps.map((s) => s.id);

  const stageStr = (status?.stage || "").toLowerCase();
  const currentStageIndex = dagStages.findIndex((s) =>
    s.keywords.some((kw) => stageStr.includes(kw))
  );

  const progressPercent = Math.min(
    100,
    Math.max(
      0,
      status?.state === "COMPLETED"
        ? 100
        : status?.state === "STOPPED"
        ? 0
        : typeof status?.overall_pct === "number" && status.overall_pct > 0
        ? Math.round(status.overall_pct)
        : typeof status?.progress === "number" && status.progress > 0
        ? Math.round(status.progress)
        : currentStageIndex >= 0
        ? Math.round(((currentStageIndex + 0.3) / dagStages.length) * 100)
        : 0
    )
  );

  const formatRuntime = (seconds: number) => {
    const s = Math.max(0, Math.round(seconds || 0));
    const mins = Math.floor(s / 60);
    const secs = Math.floor(s % 60);
    return `${mins}m ${secs}s`;
  };

  const computeOverallEta = (): string => {
    if (status?.state === "COMPLETED") return "Done";
    if (!isRunning) return "—";
    if (status?.stage_eta_str) return status.stage_eta_str;
    if (status?.eta_str) return status.eta_str;
    if (progressPercent > 2 && (status?.runtime_seconds || 0) > 4) {
      const rt = status.runtime_seconds;
      const totalEst = (rt / progressPercent) * 100;
      const rem = Math.max(0, totalEst - rt);
      const m = Math.floor(rem / 60);
      const s = Math.floor(rem % 60);
      return m > 0 ? `${m}m ${s.toString().padStart(2, "0")}s` : `${s}s`;
    }
    return "Calculating...";
  };

  return (
    <div className="space-y-6">
      {/* Telemetry Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-zinc-800 bg-zinc-950/70 p-5">
        <div>
          <div className="flex items-center space-x-2">
            <span
              className={`h-2.5 w-2.5 rounded-full ${
                isStopping
                  ? "bg-amber-400 animate-pulse"
                  : isRunning
                  ? "bg-emerald-400"
                  : status.state === "STOPPED"
                  ? "bg-red-500"
                  : status.state === "COMPLETED"
                  ? "bg-blue-400"
                  : "bg-zinc-600"
              }`}
            />
            <h2 className="text-sm font-semibold tracking-tight text-white font-sans">
              Pipeline:{" "}
              {isStopping
                ? "Halting Execution..."
                : isRunning
                ? "Processing"
                : isCompleted
                ? "Ready (Completed)"
                : canResume
                ? `Interrupted (${status.state === "FAILED" ? "Error" : "Stopped"})`
                : status.state}
            </h2>
          </div>
          <p className="mt-1 text-xs text-zinc-400">
            {status.current_file
              ? isCompleted
                ? `Completed: ${status.current_file}`
                : isRunning
                ? `Processing: ${status.current_file}`
                : canResume
                ? `Halted at ${status.sub_step || status.stage || "checkpoint"}. Click 'Resume Pipeline' to continue without re-encoding.`
                : status.current_file
              : "No active task in progress"}
          </p>
        </div>

        {/* Runtime Metrics Bar */}
        <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-zinc-300">
          <div className="flex items-center space-x-1.5 bg-zinc-900 px-2.5 py-1 rounded-md border border-zinc-800">
            <Clock className="h-3.5 w-3.5 text-zinc-400" />
            <span>Runtime: {formatRuntime(status.runtime_seconds)}</span>
          </div>

          <div className="flex items-center space-x-1.5 bg-zinc-900 px-2.5 py-1 rounded-md border border-zinc-800">
            <Clock className="h-3.5 w-3.5 text-amber-400" />
            <span className="text-amber-300">ETA: {computeOverallEta()}</span>
          </div>

          <div className="flex items-center space-x-1.5 bg-zinc-900 px-2.5 py-1 rounded-md border border-zinc-800">
            <Activity className="h-3.5 w-3.5 text-zinc-400" />
            <span>Speed: {status.speed || "1.0x"}</span>
          </div>

          {status.fps && status.fps > 0 ? (
            <div className="flex items-center space-x-1.5 bg-zinc-900 px-2.5 py-1 rounded-md border border-zinc-800">
              <span className="text-zinc-400">FPS:</span>
              <span className="text-cyan-300">{Math.round(status.fps)}</span>
            </div>
          ) : null}

          <div className="flex items-center space-x-1.5 bg-zinc-900 px-2.5 py-1 rounded-md border border-zinc-800">
            <Cpu className="h-3.5 w-3.5 text-zinc-400" />
            <span>PID: {status.pid || "—"}</span>
          </div>
        </div>

        {/* Process Action Controls */}
        <div className="flex items-center space-x-2">
          {isRunning ? (
            <button
              type="button"
              onClick={onStop}
              disabled={isStopping}
              className="flex items-center space-x-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white px-3.5 py-2 text-xs font-semibold transition-colors disabled:opacity-50"
              title="Emergency Hard-Kill (< 150ms teardown)"
            >
              <Square className="h-3.5 w-3.5 fill-white" />
              <span>{isStopping ? "Halting (SIGKILL)..." : "Stop processing"}</span>
            </button>
          ) : (
            <div className="flex items-center space-x-2">
              {status.state === "COMPLETED" && (
                <>
                  <a
                    href="/"
                    className="flex items-center space-x-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-3.5 py-2 text-xs font-semibold transition-colors shadow-md"
                    title="Watch the completed movie in cinema player"
                  >
                    <Play className="h-3.5 w-3.5 fill-white" />
                    <span>Watch in Cinema</span>
                  </a>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await fetch("/api/pipeline/reset", { method: "POST" });
                        window.location.reload();
                      } catch (e) {
                        console.error(e);
                      }
                    }}
                    className="flex items-center space-x-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 px-3 py-2 text-xs font-semibold transition-colors"
                    title="Reset monitor to clean standby state"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Standby</span>
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={handleStart}
                disabled={isSpawning}
                className={`flex items-center space-x-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors disabled:opacity-50 shadow-md ${
                  canResume
                    ? "bg-amber-500 hover:bg-amber-400 text-zinc-950 font-bold"
                    : "bg-zinc-100 hover:bg-white text-zinc-950"
                }`}
                title={canResume ? "Resume pipeline from latest verified checkpoint without re-encoding" : "Process latest video"}
              >
                <Play className="h-3.5 w-3.5 fill-zinc-950" />
                <span>
                  {isSpawning
                    ? "Starting..."
                    : canResume
                    ? "Resume Pipeline"
                    : "Process video"}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Truthful Percentage Bar (0 - 100%) */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-5 space-y-2">
        <div className="flex justify-between items-center text-xs font-mono">
          <span className="text-zinc-300 font-medium">Overall Progress</span>
          <span className="text-zinc-100 font-bold">{progressPercent}%</span>
        </div>
        <div className="h-2 w-full rounded-full bg-zinc-900 overflow-hidden border border-zinc-800">
          <div
            className={`h-full transition-all duration-200 ease-out ${
              status.state === "STOPPED" ? "bg-red-500" : "bg-zinc-100"
            }`}
            style={{ width: `${progressPercent}%` }}
          />
        </div>
      </div>

      {/* Granular Packaging Sub-Rung HUD (Displayed during Packaging, when sub-step is active, or when completed) */}
      {(currentStageIndex === 1 || status.sub_step || status.state === "COMPLETED" || progressPercent >= 100) && (
        <div className="rounded-xl border border-zinc-700 bg-zinc-900/80 p-5 space-y-4 shadow-lg">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-3">
            <div className="flex items-center space-x-2">
              <span
                className={`h-2 w-2 rounded-full ${
                  status.state === "COMPLETED" ? "bg-emerald-400" : "bg-cyan-400 animate-pulse"
                }`}
              />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-white">
                Stage 1 Packaging & Downsampling Rungs (Native 4K, 1440p, 1080p, 720p, 480p, 360p)
              </h3>
            </div>

            {/* Granular Live Telemetry Pill Cluster */}
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
              {status.state === "COMPLETED" && (
                <span className="px-2 py-0.5 rounded bg-emerald-950/60 border border-emerald-800/80 text-emerald-300 font-semibold">
                  All Rungs Verified (Zero-Loss CMAF)
                </span>
              )}
              {status.sub_step && status.state !== "COMPLETED" && (
                <span className="px-2 py-0.5 rounded bg-cyan-950/60 border border-cyan-800/80 text-cyan-300 font-semibold">
                  {status.sub_step}: {status.sub_step_name || status.rendition}
                </span>
              )}
              {isRunning && status.active_segment && status.total_segments ? (
                <span className="px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-zinc-200">
                  Segment {status.active_segment} / {status.total_segments}
                </span>
              ) : null}
              {isRunning && status.fps && status.fps > 0 ? (
                <span className="px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-emerald-300">
                  {Math.round(status.fps)} FPS
                </span>
              ) : null}
              {isRunning && status.speed && (
                <span className="px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-purple-300">
                  {status.speed}
                </span>
              )}
              {isRunning && status.eta_str && (
                <span className="px-2 py-0.5 rounded bg-amber-950/60 border border-amber-800/80 text-amber-300 font-medium">
                  ETA: {status.eta_str}
                </span>
              )}
            </div>
          </div>

          {/* Active Sub-Rung Progress (Only during active encoding) */}
          {isRunning && status.rendition_pct !== undefined && status.rendition_pct > 0 && (
            <div className="space-y-1.5">
              <div className="flex justify-between items-center text-[11px] font-mono text-zinc-300">
                <span>Active Rendition [{status.rendition || status.sub_step_name}]</span>
                <span className="text-cyan-300 font-bold">{Math.round(status.rendition_pct)}%</span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
                <div
                  className="h-full bg-cyan-400 transition-all duration-200"
                  style={{ width: `${Math.min(100, Math.max(0, status.rendition_pct))}%` }}
                />
              </div>
            </div>
          )}

          {/* Observable Packaging Sub-Rungs */}
          <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-2 pt-1">
            {packagingSubSteps.map((step) => {
              const curSub = status.sub_step || "";
              const curIdx = packagingOrder.indexOf(curSub);
              const stepIdx = packagingOrder.indexOf(step.id);
              const isSubDone =
                status.state === "COMPLETED" ||
                currentStageIndex > 1 ||
                (curIdx >= 0 && stepIdx >= 0 && curIdx > stepIdx);
              const isSubCurrent = isRunning && curSub === step.id && !isSubDone;

              return (
                <div
                  key={step.id}
                  className={`rounded-lg border p-2 text-center transition-all ${
                    isSubCurrent
                      ? "border-cyan-500/80 bg-cyan-950/30 text-white shadow-sm"
                      : isSubDone
                      ? "border-emerald-900/50 bg-emerald-950/20 text-emerald-300"
                      : "border-zinc-900 bg-zinc-950/20 text-zinc-600 opacity-60"
                  }`}
                >
                  <div className="flex items-center justify-center space-x-1 mb-1">
                    <span className="font-mono text-[10px] font-bold">
                      {step.id}
                    </span>
                    {isSubDone && <Check className="h-3 w-3 text-emerald-400" />}
                    {isSubCurrent && <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 animate-ping" />}
                  </div>
                  <div className="text-[11px] font-semibold truncate" title={step.label}>
                    {step.label}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 3-Worker M2 Concurrency HUD (Active when concurrent DAG runs) */}
      {isRunning && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 space-y-3">
          <div className="flex items-center justify-between border-b border-zinc-800/80 pb-2">
            <div className="flex items-center space-x-2">
              <span className="h-2 w-2 rounded-full bg-purple-400 animate-pulse" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
                Apple Silicon M2 Hardware Concurrency DAG (3 Active Workers)
              </h3>
            </div>
            <span className="text-[10px] font-mono text-zinc-500">
              Media Engine + Neural Engine + GPU/MPS
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 font-mono text-xs">
            {/* Worker 1 */}
            <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/60 p-3 space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-cyan-400 font-semibold">Worker 1: Packaging</span>
                <span className="text-zinc-500 text-[10px]">ASIC VideoToolbox</span>
              </div>
              <p className="text-[11px] text-zinc-300">
                {status.sub_step_name || (currentStageIndex === 1 ? "Downsampling renditions" : currentStageIndex > 1 ? "Complete" : "Queued")}
              </p>
              {status.active_segment && status.total_segments ? (
                <div className="text-[10px] text-zinc-400">
                  Seg {status.active_segment}/{status.total_segments} @ {status.speed || "—"}
                </div>
              ) : null}
            </div>

            {/* Worker 2 */}
            <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/60 p-3 space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-amber-400 font-semibold">Worker 2: Audio & Subs</span>
                <span className="text-zinc-500 text-[10px]">VideoToolbox DSP / MPS</span>
              </div>
              <p className="text-[11px] text-zinc-300">
                {currentStageIndex === 2
                  ? "Separating dialogue & atmosphere stems"
                  : currentStageIndex === 3
                  ? "Subtitle forced alignment"
                  : currentStageIndex > 3
                  ? "Dual stems verified"
                  : "Standby / Initializing"}
              </p>
              <div className="text-[10px] text-zinc-400">
                dialogue.m4a + atmosphere.m4a
              </div>
            </div>

            {/* Worker 3 */}
            <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/60 p-3 space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-emerald-400 font-semibold">Worker 3: Keyframing & Ambient</span>
                <span className="text-zinc-500 text-[10px]">Apple Neural Engine</span>
              </div>
              <p className="text-[11px] text-zinc-300">
                {currentStageIndex === 4
                  ? "Assembling 10x10 WebP spritesheets"
                  : currentStageIndex === 5
                  ? "Computing 2Hz Oklab ambient light"
                  : currentStageIndex > 5
                  ? "Visuals verified"
                  : "Standby / Initializing"}
              </p>
              <div className="text-[10px] text-zinc-400">
                thumbnails.vtt + ambient.json
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Visual Step-by-Step DAG Progress Tracker */}
      <div className="space-y-3">
        <h3 className="text-xs font-medium uppercase tracking-wider text-zinc-400">
          Pipeline Stages
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {dagStages.map((stage) => {
            const isCompleted =
              status.state === "COMPLETED" ||
              (currentStageIndex >= 0 && stage.idx < currentStageIndex);
            const isCurrent = currentStageIndex === stage.idx && isRunning;

            return (
              <div
                key={stage.idx}
                className={`rounded-xl border p-4 transition-colors ${
                  isCurrent
                    ? "border-zinc-600 bg-zinc-900/90 shadow-sm"
                    : isCompleted
                    ? "border-zinc-800 bg-zinc-950/60"
                    : "border-zinc-850 bg-zinc-950/30 opacity-60"
                }`}
              >
                <div className="flex items-start justify-between">
                  <div className="flex items-center space-x-2">
                    <span className="font-mono text-xs font-semibold text-zinc-500">
                      #{stage.idx + 1}
                    </span>
                    <h4 className="text-xs font-semibold text-zinc-200">
                      {stage.title}
                    </h4>
                  </div>

                  {isCompleted ? (
                    <span className="flex items-center space-x-1 text-emerald-400 text-[11px]">
                      <Check className="h-3.5 w-3.5" />
                      <span>Done</span>
                    </span>
                  ) : isCurrent ? (
                    <span className="flex items-center space-x-1 text-emerald-400 text-[11px]">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      <span>In progress</span>
                    </span>
                  ) : (
                    <span className="text-zinc-600">
                      <Layers className="h-3.5 w-3.5" />
                    </span>
                  )}
                </div>

                <p className="text-[11px] text-zinc-400 mt-2 leading-relaxed">
                  {stage.desc}
                </p>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
