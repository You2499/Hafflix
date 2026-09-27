"use client";

import React, { useState } from "react";
import type { LibraryAsset, ProcessingJobCard } from "@/types/v3";
import { etaLabel, viewerDuration } from "@/lib/catalog-selectors";
import { TitleArtwork } from "./TitleArtwork";
import { hrefForWatch, prewarmTitle } from "@/lib/watch-handoff";
import { ActionButton } from "./primitives/ActionButton";
import { ProgressRule } from "./primitives/ProgressRule";

interface SpotlightProps {
  asset?: LibraryAsset | null;
  job?: ProcessingJobCard | null;
  onOpenDetails?: (asset: LibraryAsset) => void;
  onOpenJob?: (job: ProcessingJobCard) => void;
}

/**
 * High-End Cinematic Feature Billboard:
 * - 380px (mobile) to 640px (desktop) viewport anchoring; taller content
 *   grows naturally upward over the full-bleed backdrop (bottom-anchored)
 * - 3-Way Compound Cinematic Gradient Veil (bottom, left, and top vignette)
 * - Layer 2: Floating Obsidian Card Panel (#141414/85, 16px radius, backdrop blur)
 * - Layer 3: Title Treatment or Inter display-xl headline (70px / -1.2px tracking)
 * - Layer 3: Full unclamped synopsis — never truncated with ellipsis
 * - Layer 4: Action cluster (Play + More info OR Solid preparing pill + ETA + progress rule)
 * - Zero AI Slop: No pulsing, no fake spinners, no weird gradients.
 */
export function Spotlight({ asset, job, onOpenDetails, onOpenJob }: SpotlightProps) {
  const [treatmentFailed, setTreatmentFailed] = useState(false);

  if (!asset && !job) return null;

  const isProcessing = !asset && Boolean(job);
  const title = asset?.title ?? job?.title ?? "";
  const posterUrl = asset ? (asset.backdropUrl || asset.posterUrl) : (job?.posterUrl ?? null);
  const treatmentUrl = asset?.titleTreatmentUrl ?? job?.titleTreatmentUrl ?? null;

  const duration = asset ? viewerDuration(asset.durationSeconds) : null;
  const metaItems = [
    asset?.releaseYear ? String(asset.releaseYear) : null,
    duration,
  ].filter(Boolean);

  const percent = job ? Math.max(0, Math.min(100, Math.floor(job.progressPercent))) : 0;
  const eta = job ? etaLabel(job.etaSeconds, percent) : null;
  const stageUpper = job?.currentStage ? String(job.currentStage).toUpperCase() : "";

  return (
    <section aria-label={`Featured: ${title}`} className="relative w-full overflow-hidden bg-[#0A0A0A]">
      {/* Layer 0: Full-bleed backdrop artwork */}
      <div className="absolute inset-0">
        <TitleArtwork src={posterUrl} title={title} layout="hero" eager dimmed={isProcessing} />
        {/* Layer 1: Compound Exponential Cinematic Scrim Veils */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[48%] sm:h-[58%] lg:h-[75%] scrim-hero-bottom" />
        <div className="pointer-events-none absolute inset-y-0 left-0 hidden lg:block lg:w-[55%] xl:w-[50%] scrim-hero-left" />
        <div className="pointer-events-none absolute inset-x-0 top-0 h-24 sm:h-28 bg-gradient-to-b from-[#0A0A0A]/70 via-transparent to-transparent" />
      </div>

      {/* Layer 2: Viewport-Anchored Content Container shifted to left with standard gutter */}
      <div className="relative z-10 flex min-h-[380px] sm:min-h-[460px] md:min-h-[560px] lg:min-h-[640px] w-full flex-col justify-end px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14 pb-4 sm:pb-5 lg:pb-8 pt-14 sm:pt-18">
        <div className="w-full max-w-[620px] lg:max-w-[700px]">
          {/* Layer 4 (Processing): Solid Preparing Status Pill — ZERO PULSE */}
          {isProcessing && job && (
            <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-[#333333] bg-[#1E1E1E]/90 px-3.5 py-1.5 font-sans text-button-sm uppercase tracking-wider text-white shadow-lg backdrop-blur-sm">
              <span className="h-2 w-2 rounded-full bg-[#E60023] shrink-0" aria-hidden="true" />
              PREPARING · {stageUpper} · {percent}%
            </div>
          )}

          {/* Layer 3: Title Treatment SVG/PNG or Inter Display-XL Headline */}
          {treatmentUrl && !treatmentFailed ? (
            <div className="mb-3.5 sm:mb-4 h-[72px] sm:h-[96px] md:h-[128px] lg:h-[160px] max-w-[260px] sm:max-w-[360px] md:max-w-[440px] lg:max-w-[480px] flex items-end overflow-hidden drop-shadow-[0_4px_16px_rgba(0,0,0,0.85)]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={treatmentUrl}
                alt={title}
                draggable={false}
                decoding="async"
                onError={() => setTreatmentFailed(true)}
                className="max-h-[72px] sm:max-h-[96px] md:max-h-[128px] lg:max-h-[160px] w-auto max-w-full object-contain object-left"
              />
            </div>
          ) : (
            <div className="mb-3.5 sm:mb-4 min-h-[72px] sm:min-h-[96px] md:min-h-[128px] lg:min-h-[160px] flex items-end">
              <h1 className="line-clamp-2 max-w-[620px] font-sans text-2xl sm:text-4xl md:text-5xl lg:text-display-xl font-semibold leading-[1.08] tracking-[-1.2px] text-white drop-shadow-[0_4px_20px_rgba(0,0,0,0.9)]">
                {title}
              </h1>
            </div>
          )}

          {/* Layer 3: Metadata Line */}
          {metaItems.length > 0 && (
            <p className="tnum mt-3 font-sans text-body-sm font-medium text-white/80 drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]">
              {metaItems.join(" · ")}
            </p>
          )}

          {/* Layer 4 (Processing): Telemetry & Deterministic Progress Rule */}
          {isProcessing && job && (
            <>
              <p className="tnum mt-2 font-sans text-body-sm font-medium text-white/70 drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]">
                {eta} · Stage: {job.currentStage}
              </p>
              <div className="mt-4 w-full max-w-[420px]">
                <ProgressRule
                  fraction={percent / 100}
                  label={`Preparing ${job.title}`}
                  valuetext={`${percent} percent preparing`}
                  tone="signal"
                  height={4}
                />
              </div>
            </>
          )}

          {/* Layer 3: Full synopsis in Inter body-md (16px, 1.4 line-height, text #D4D4D4) — never clamped */}
          {asset?.synopsis && (
            <p className="mt-3 max-w-[560px] font-sans text-body-md leading-[1.4] text-[#D4D4D4] font-normal drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]">
              {asset.synopsis}
            </p>
          )}

          {/* Layer 4: Action Cluster */}
          <div className="mt-6 flex items-center gap-3">
            {asset && (
              <>
                <ActionButton
                  variant="play"
                  size="lg"
                  label="Play"
                  ariaLabel={`Play ${asset.title}`}
                  href={hrefForWatch(asset.id)}
                  onFocus={() => prewarmTitle(asset.id)}
                  onPointerDown={() => prewarmTitle(asset.id)}
                  leadingIcon="play"
                />
                <ActionButton
                  variant="secondary"
                  size="lg"
                  label="More info"
                  ariaLabel={`More info about ${asset.title}`}
                  onPress={() => onOpenDetails?.(asset)}
                  leadingIcon="info"
                />
              </>
            )}

            {isProcessing && job && (
              <ActionButton
                variant="play"
                size="lg"
                label="View Progress"
                ariaLabel={`View processing progress for ${job.title}`}
                onPress={() => onOpenJob?.(job)}
                leadingIcon="info"
              />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
