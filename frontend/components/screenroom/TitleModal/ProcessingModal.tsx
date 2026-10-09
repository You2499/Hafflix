"use client";

import React from "react";
import { useRouter } from "next/navigation";
import { Clock, Play, Sparkles, X } from "lucide-react";
import type { LibraryAsset, ProcessingJobCard } from "@/types/v3";
import { etaLabel } from "@/lib/catalog-selectors";
import { formatDuration } from "@/lib/formatters";
import { useTreatmentSourceUrl } from "@/hooks/useTreatmentSource";
import { DialogShell } from "../primitives/DialogShell";
import { ActionButton } from "../primitives/ActionButton";
import { SkeletonImage } from "../primitives/SkeletonImage";

interface ProcessingModalProps {
  job: ProcessingJobCard | null;
  posterUrl: string | null;
  isOpen: boolean;
  onClose: () => void;
  finishedAsset: LibraryAsset | null;
}

const STAGE_METADATA: Record<string, { label: string; description: string; step: number }> = {
  INGEST: { label: "Ingest", description: "Verifying container integrity and master source file.", step: 1 },
  PROBE: { label: "Format Probing", description: "Analyzing audio/video codecs, raster geometry, and color metadata.", step: 2 },
  INTEGRITY: { label: "Integrity Check", description: "Checking for bitstream corruption or missing frames.", step: 3 },
  TIMELINE: { label: "Timeline Analysis", description: "Calculating timecodes and presentation timestamps.", step: 4 },
  COLOR: { label: "Color Space & Dynamic Range", description: "Detecting Dolby Vision, HDR10, and color primaries.", step: 5 },
  AUDIO: { label: "Audio Analysis", description: "Probing audio channels, loudness compliance, and sample rates.", step: 6 },
  SCENES: { label: "Scene Cut Detection", description: "Locating natural scene boundaries for optimal keyframing.", step: 7 },
  COMPLEXITY: { label: "Spatial & Temporal Complexity", description: "Profiling visual motion and bitrate requirements.", step: 8 },
  THUMBNAILS: { label: "Storyboard Thumbnails", description: "Generating scrubbing preview tiles and WebVTT storyboard.", step: 9 },
  SUBTITLES: { label: "Subtitle Extraction", description: "Extracting and validating text subtitle tracks and timecodes.", step: 10 },
  ENCODE_PLAN: { label: "Encoding Plan", description: "Building multi-rung bitrate and resolution ladder.", step: 11 },
  QUALITY_SEARCH: { label: "VMAF Quality Target", description: "Optimizing CRF and encoder targets for visual transparency.", step: 12 },
  VIDEO: { label: "Video Encoding", description: "Encoding high-efficiency multi-rung video streams (4K / 1440p / 1080p).", step: 13 },
  AUDIO_DELIVERY: { label: "Audio Delivery", description: "Packaging 5.1 surround sound and stereo audio streams.", step: 14 },
  PACKAGE: { label: "CMAF Packaging", description: "Segmenting audio and video into fragmented MP4 containers.", step: 15 },
  HLS: { label: "HLS Authoring", description: "Generating adaptive bitrate playlists and master manifest.", step: 16 },
  TRICKPLAY: { label: "Trickplay Index", description: "Building fast-forward and rewind I-frame indices.", step: 17 },
  MANIFESTS: { label: "Manifest Finalization", description: "Validating HLS manifests and segment byte ranges.", step: 18 },
  QC: { label: "Quality Control", description: "Verifying audio/video sync, frame accuracy, and manifest integrity.", step: 19 },
  BROWSER_QUALIFICATION: { label: "Playback Verification", description: "Verifying real-time playback qualification.", step: 20 },
  PUBLISH: { label: "Publishing to Library", description: "Registering title in the active catalog.", step: 21 },
  CLEANUP: { label: "Reclaiming Space", description: "Verifying the package, then deleting the encode files it replaced.", step: 22 },
};

const TOTAL_STAGES = 22;

/**
 * Consumer-Facing Preparation Telemetry Dialog:
 * - NO cancel job button, NO retry/resume buttons, NO logs, NO speed telemetry.
 * - Simple separated horizontal progress bar.
 * - Current stage with human-friendly description.
 * - Basic stats: overall percentage, ETA, elapsed time.
 * - NO horizontal dividers at all!
 */
export function ProcessingModal({
  job,
  posterUrl,
  isOpen,
  onClose,
  finishedAsset,
}: ProcessingModalProps) {
  const router = useRouter();

  // Fresh versioned treatment-source first (see below). Hooked before the
  // early return so hook order stays stable across open/close.
  const liveSourceUrl = useTreatmentSourceUrl(
    isOpen ? (job?.assetId || finishedAsset?.id || null) : null,
  );

  if (!isOpen || (!job && !finishedAsset)) return null;

  const currentJob: ProcessingJobCard = job ?? {
    id: finishedAsset?.id ?? "",
    assetId: finishedAsset?.id ?? "",
    title: finishedAsset?.title ?? "",
    status: "COMPLETED",
    currentStage: "PUBLISH",
    progressPercent: 100,
    etaSeconds: 0,
    elapsedSeconds: 0,
    createdAt: new Date().toISOString(),
    playable: true,
    posterUrl: finishedAsset?.posterUrl ?? null,
  };

  const isCompleted = currentJob.status === "COMPLETED" || Boolean(finishedAsset);
  const stageKey = String(currentJob.currentStage || "VIDEO").toUpperCase();
  const stageMeta = STAGE_METADATA[stageKey] ?? {
    label: stageKey,
    description: "Processing media streams for playback.",
    step: 13,
  };

  const percent = Math.max(0, Math.min(100, Math.floor(currentJob.progressPercent)));
  const eta = etaLabel(currentJob.etaSeconds, percent);
  const currentStep = isCompleted ? TOTAL_STAGES : stageMeta.step;

  // Vertical treatment-source poster first (fresh versioned URL fetched
  // on demand — the READY-only library payload never covers processing
  // titles, and unversioned inline URLs stick in Next's optimizer cache
  // for up to an hour after an admin swaps the source).
  const effectivePoster =
    liveSourceUrl ??
    posterUrl ??
    (currentJob.assetId ? `/media/${currentJob.assetId}/title-treatment-source.webp` : null) ??
    finishedAsset?.titleTreatmentSourceUrl ??
    currentJob.posterUrl ??
    null;

  return (
    <DialogShell open={isOpen} labelledBy="sr-processing-title" width="lg" onClose={onClose}>
      <div className="bg-[#141414] p-6 sm:p-8 space-y-6 max-h-[90vh] overflow-y-auto scrollbar-none">
        {/* Header: Poster thumbnail + Title + 40px Close Button */}
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-4">
            {/* Vertical treatment-source frame (standard 2:3 aspect ratio); centered Hafflix logo when no art exists yet */}
            <div className="relative h-14 sm:h-16 aspect-[2/3] shrink-0 overflow-hidden rounded-[8px] border border-[#262626] bg-[#0E0E0E]">
              {effectivePoster ? (
                <SkeletonImage
                  src={effectivePoster}
                  alt=""
                  sizes="120px"
                  toneClassName="bg-[#1C1C1C]"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center p-1.5" aria-hidden="true">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src="/hafflix-logo.png"
                    alt=""
                    draggable={false}
                    className="max-h-6 max-w-full object-contain opacity-80"
                  />
                </div>
              )}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex items-center rounded-[6px] px-2.5 py-1 font-sans text-[11px] font-bold uppercase tracking-wider ${
                    isCompleted
                      ? "bg-[#33D17A]/15 text-[#33D17A]"
                      : "bg-[#E60023] text-white"
                  }`}
                >
                  {isCompleted ? "READY TO WATCH" : "PREPARING"}
                </span>
              </div>
              <h2 id="sr-processing-title" className="mt-1 font-sans text-heading-md font-semibold text-white">
                {currentJob.title}
              </h2>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="sr-focusable flex h-10 w-10 shrink-0 items-center justify-center rounded-[8px] bg-[#1C1C1C] text-[#8E8E8E] transition-colors duration-150 hover:bg-[#262626] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Current Stage Indicator & Friendly Description */}
        <div className="rounded-[12px] border border-[#242424] bg-[#161616] p-4 space-y-1.5">
          <div className="flex items-center justify-between">
            <p className="font-sans text-xs font-bold uppercase tracking-wider text-[#8E8E8E]">
              Current Stage: {stageMeta.label}
            </p>
            <span className="tnum font-sans text-xs font-semibold text-white/70">
              {currentStep} of {TOTAL_STAGES}
            </span>
          </div>
          <p className="font-sans text-sm text-[#D4D4D4] leading-relaxed">
            {stageMeta.description}
          </p>
        </div>

        {/* Separated Horizontal Animated Progress Bar */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-sans text-xs font-medium text-[#8E8E8E]">Pipeline Progress</span>
            <span className="tnum font-sans text-sm font-bold text-white">{percent}%</span>
          </div>

          {/* 21 Separated Horizontal Segments */}
          <div className="flex w-full gap-1" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
            {Array.from({ length: TOTAL_STAGES }).map((_, idx) => {
              const stepNumber = idx + 1;
              const isPast = stepNumber < currentStep;
              const isCurrent = stepNumber === currentStep;

              return (
                <div
                  key={idx}
                  className={`h-2 flex-1 rounded-[2px] transition-all duration-300 ${
                    isPast
                      ? "bg-[#E60023]"
                      : isCurrent
                        ? isCompleted
                          ? "bg-[#33D17A]"
                          : "bg-white shadow-[0_0_8px_rgba(255,255,255,0.6)]"
                        : "bg-[#222222]"
                  }`}
                />
              );
            })}
          </div>
        </div>

        {/* Basic Stats Grid: No logs, no speeds, pure clean metrics */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <div className="rounded-[10px] border border-[#242424] bg-[#161616] p-3 text-left">
            <p className="font-sans text-[11px] font-medium uppercase tracking-wider text-[#8E8E8E]">Status</p>
            <p className="mt-1 font-sans text-sm font-semibold text-white">
              {isCompleted ? "Completed" : "Active Encoding"}
            </p>
          </div>

          <div className="rounded-[10px] border border-[#242424] bg-[#161616] p-3 text-left">
            <p className="font-sans text-[11px] font-medium uppercase tracking-wider text-[#8E8E8E]">Estimated Time</p>
            <p className="mt-1 font-sans text-sm font-semibold text-white">
              {isCompleted ? "Ready Now" : eta}
            </p>
          </div>

          <div className="rounded-[10px] border border-[#242424] bg-[#161616] p-3 text-left col-span-2 sm:col-span-1">
            <p className="font-sans text-[11px] font-medium uppercase tracking-wider text-[#8E8E8E]">Elapsed Time</p>
            <p className="tnum mt-1 font-sans text-sm font-semibold text-white">
              {formatDuration(currentJob.elapsedSeconds ?? 0)}
            </p>
          </div>
        </div>

        {/* Action Button — only once the title is ready to play */}
        {finishedAsset && (
          <div className="pt-2 flex justify-end gap-3">
            <ActionButton
              variant="play"
              size="lg"
              label="Play Movie"
              ariaLabel="Play movie"
              onPress={() => {
                router.push(`/watch/${finishedAsset.id}`);
                onClose();
              }}
              leadingIcon="play"
            />
          </div>
        )}
      </div>
    </DialogShell>
  );
}

export function UnavailableDialog({
  title,
  isOpen,
  onClose,
}: {
  title: string | null;
  isOpen: boolean;
  onClose: () => void;
}) {
  if (!isOpen || !title) return null;
  return (
    <DialogShell open labelledBy="sr-unavail-title" width="sm" onClose={onClose}>
      <div className="bg-[#141414] p-6 sm:p-8 space-y-4 max-h-[90vh] overflow-y-auto scrollbar-none">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="font-sans text-[11px] font-bold uppercase tracking-[0.08em] text-[#FF5C5C]">
              Processing Not Completed
            </p>
            <h3 id="sr-unavail-title" className="mt-1 font-sans text-heading-md font-semibold text-white">
              {title}
            </h3>
          </div>
          <button
            type="button"
            autoFocus
            aria-label="Close"
            onClick={onClose}
            className="sr-focusable flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1C1C1C] text-[#8E8E8E] transition-colors duration-150 hover:bg-[#262626] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="font-sans text-sm leading-relaxed text-[#D4D4D4]">
          This title encountered an error during transcoding and cannot be played at this time.
        </p>
        <div className="pt-3">
          <ActionButton
            variant="secondary"
            size="md"
            label="Browse other titles"
            ariaLabel="Browse other titles"
            onPress={onClose}
            fullWidth
          />
        </div>
      </div>
    </DialogShell>
  );
}
