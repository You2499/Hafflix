"use client";

import React, { useEffect, useRef, useState } from "react";
import type { LibraryAsset, ProcessingJobCard } from "@/types/v3";
import { etaLabel, viewerDuration } from "@/lib/catalog-selectors";
import { useDecodedImgRef } from "@/lib/img-ready";
import { TitleArtwork } from "./TitleArtwork";
import { hrefForWatch, prewarmTitle } from "@/lib/watch-handoff";
import { ActionButton } from "./primitives/ActionButton";
import { ProgressRule } from "./primitives/ProgressRule";

interface SpotlightProps {
  asset?: LibraryAsset | null;
  job?: ProcessingJobCard | null;
  onOpenDetails?: (asset: LibraryAsset) => void;
  onOpenJob?: (job: ProcessingJobCard) => void;
  /** Fires once when the card is fully revealed (photo + text together). */
  onReady?: () => void;
}

/**
 * Raised Cinematic Billboard Card:
 * - Inset rounded box (20px mobile / 24px sm+), hairline ring, deep shadow —
 *   the card edge IS the boundary, so there is no page edge to melt.
 * - 3/4 viewport tall on desktop (75vh), compact on mobile (~440px).
 * - Full-bleed artwork inside the card + exponential bottom scrim for text.
 * - Title Treatment or Inter display-xl headline, full unclamped synopsis.
 * - Action cluster (Play + More info OR preparing pill + ETA + progress).
 * - Zero AI Slop: No pulsing, no fake spinners, no weird gradients.
 */
export function Spotlight({ asset, job, onOpenDetails, onOpenJob, onReady }: SpotlightProps) {
  const [treatmentFailed, setTreatmentFailed] = useState(false);
  const [treatmentLoaded, setTreatmentLoaded] = useState(false);
  const [heroSettled, setHeroSettled] = useState(false);
  const [forceShow, setForceShow] = useState(false);

  // Safety: never hold the card past a few seconds even if an image stalls.
  useEffect(() => {
    const timer = window.setTimeout(() => setForceShow(true), 4000);
    return () => window.clearTimeout(timer);
  }, []);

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

  // All-at-once: text content joins the photo + treatment in the same
  // dissolve — never synopsis-early/image-late. One system, one instant.
  const showAll =
    forceShow || (heroSettled && (!treatmentUrl || treatmentFailed || treatmentLoaded));

  // Report full reveal once so the host can lift its skeleton cover in the
  // same instant — the handoff is skeleton → complete card, no middle state.
  const readyFired = useRef(false);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  useEffect(() => {
    if (showAll && !readyFired.current) {
      readyFired.current = true;
      onReadyRef.current?.();
    }
  }, [showAll]);

  // Cache-hot treatment can decode before onLoad attaches — resolve on mount.
  const treatmentRef = useDecodedImgRef(
    () => setTreatmentLoaded(true),
    () => setTreatmentFailed(true),
  );

  if (!asset && !job) return null;

  return (
    <section
      aria-label={`Featured: ${title}`}
      className="relative w-full overflow-hidden rounded-[20px] bg-[#0A0A0A] shadow-[0_24px_80px_rgba(0,0,0,0.55)] ring-1 ring-white/10 sm:rounded-[24px]"
    >
      {/* Layer 0: Card-bleed backdrop artwork — held until the treatment
          is also decoded so both reveal in the same instant */}
      <div className="absolute inset-0">
        <TitleArtwork
          src={posterUrl}
          title={title}
          layout="hero"
          eager
          dimmed={isProcessing}
          reveal={!treatmentUrl || treatmentFailed || treatmentLoaded}
          onLoad={() => setHeroSettled(true)}
          onError={() => setHeroSettled(true)}
        />
        {/* Neutral diffused top light (atmosphere only — scrims keep text contrast) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "radial-gradient(110% 70% at 50% 0%, rgba(226, 226, 228, 0.16) 0%, transparent 70%)",
          }}
        />
        {/* Layer 1: Exponential bottom scrim + left veil for text contrast */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[55%] sm:h-[60%] lg:h-[65%] scrim-hero-bottom" />
        <div className="pointer-events-none absolute inset-y-0 left-0 hidden lg:block lg:w-[55%] xl:w-[50%] scrim-hero-left" />
        <div className="pointer-events-none absolute inset-x-0 top-0 h-24 sm:h-28 bg-gradient-to-b from-black/60 via-transparent to-transparent" />
        {/* Film grain above artwork, diffusion and scrims — kills banding lines */}
        <div aria-hidden="true" className="hx-grain pointer-events-none absolute inset-0" />
      </div>

      {/* Layer 2: Bottom-anchored content — gutters match rails/masthead */}
      <div className="relative z-10 flex min-h-[440px] w-full flex-col justify-end px-5 pb-6 pt-16 sm:min-h-[560px] sm:px-8 sm:pb-8 md:px-10 lg:min-h-[75vh] lg:px-12 lg:pb-10 xl:px-14">
        <div
          className={`w-full max-w-[620px] lg:max-w-[700px] transition-opacity duration-300 ease-out ${
            showAll ? "opacity-100" : "opacity-0"
          }`}
        >
          {/* Layer 4 (Processing): Solid Preparing Status Pill — ZERO PULSE */}
          {isProcessing && job && (
            <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-[#333333] bg-[#1E1E1E]/90 px-3.5 py-1.5 font-sans text-button-sm uppercase tracking-wider text-white shadow-lg backdrop-blur-sm">
              <span className="h-2 w-2 rounded-full bg-[#E60023] shrink-0" aria-hidden="true" />
              PREPARING · {stageUpper} · {percent}%
            </div>
          )}

          {/* Layer 3: Title Treatment — always laid out (no shift), revealed
              only once hero + logo have both decoded so they arrive together */}
          {treatmentUrl && !treatmentFailed ? (
            <div className="mb-3.5 sm:mb-4 h-[56px] sm:h-[96px] md:h-[128px] lg:h-[160px] max-w-[220px] sm:max-w-[360px] md:max-w-[440px] lg:max-w-[480px] flex items-end overflow-hidden drop-shadow-[0_4px_16px_rgba(0,0,0,0.85)]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                ref={treatmentRef}
                src={treatmentUrl}
                alt={title}
                draggable={false}
                decoding="async"
                onLoad={() => setTreatmentLoaded(true)}
                onError={() => setTreatmentFailed(true)}
                className={`max-h-[56px] sm:max-h-[96px] md:max-h-[128px] lg:max-h-[160px] w-auto max-w-full object-contain object-left transition-opacity duration-150 ease-out ${
                  heroSettled && treatmentLoaded ? "opacity-100" : "opacity-0"
                }`}
              />
            </div>
          ) : (
            <div className="mb-3.5 sm:mb-4 min-h-[56px] sm:min-h-[96px] md:min-h-[128px] lg:min-h-[160px] flex items-end">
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

          {/* Layer 3: Full synopsis — 14px on mobile, body-md from sm up. Never clamped.
              Mobile gets full-white text + a tighter, heavier shadow: there is
              no left veil below lg, so gray text drowns on bright backdrops.
              sm+ keeps the #D4D4D4 tone that reads as amazing there. */}
          {asset?.synopsis && (
            <p className="mt-3 max-w-[560px] font-sans text-sm sm:text-body-md leading-[1.4] text-white sm:text-[#D4D4D4] font-normal drop-shadow-[0_2px_12px_rgba(0,0,0,0.95)] sm:drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]">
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
