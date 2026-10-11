"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type { LibraryAsset, ProcessingJobCard, SpotlightChip } from "@/types/v3";
import { etaLabel, viewerDuration } from "@/lib/catalog-selectors";
import { optimizedTreatment } from "@/lib/treatment";
import { TitleArtwork } from "./TitleArtwork";
import { hrefForWatch, prewarmTitle } from "@/lib/watch-handoff";
import { ActionButton } from "./primitives/ActionButton";
import { ProgressRule } from "./primitives/ProgressRule";
import {
  Clapperboard,
  Video,
  User,
  Flame,
  Sparkles,
  Zap,
  Shield,
  Sword,
  Popcorn,
  Car,
  Film,
  Star,
  Heart,
  Compass,
  Mountain,
  Trophy,
} from "lucide-react";

function ChipIcon({ name, className = "size-3.5 sm:size-[18px] shrink-0" }: { name: string; className?: string }) {
  const icon = name.toLowerCase().trim();
  switch (icon) {
    case "clapperboard":
      return <Clapperboard className={`${className} text-amber-400`} aria-hidden="true" />;
    case "video":
      return <Video className={`${className} text-sky-400`} aria-hidden="true" />;
    case "user":
    case "users":
      return <User className={`${className} text-zinc-300`} aria-hidden="true" />;
    case "flame":
    case "fire":
      return <Flame className={`${className} text-orange-400`} aria-hidden="true" />;
    case "zap":
    case "lightning":
      return <Zap className={`${className} text-yellow-400`} aria-hidden="true" />;
    case "shield":
      return <Shield className={`${className} text-emerald-400`} aria-hidden="true" />;
    case "sword":
    case "swords":
      return <Sword className={`${className} text-rose-400`} aria-hidden="true" />;
    case "popcorn":
      return <Popcorn className={`${className} text-amber-300`} aria-hidden="true" />;
    case "car":
      return <Car className={`${className} text-cyan-400`} aria-hidden="true" />;
    case "star":
      return <Star className={`${className} text-yellow-300`} aria-hidden="true" />;
    case "heart":
      return <Heart className={`${className} text-rose-400`} aria-hidden="true" />;
    case "compass":
      return <Compass className={`${className} text-teal-400`} aria-hidden="true" />;
    case "mountain":
      return <Mountain className={`${className} text-teal-300`} aria-hidden="true" />;
    case "trophy":
      return <Trophy className={`${className} text-amber-400`} aria-hidden="true" />;
    case "film":
      return <Film className={`${className} text-zinc-300`} aria-hidden="true" />;
    case "sparkles":
    case "sparkle":
    default:
      return <Sparkles className={`${className} text-amber-300`} aria-hidden="true" />;
  }
}

interface SpotlightProps {
  asset?: LibraryAsset | null;
  job?: ProcessingJobCard | null;
  chips?: SpotlightChip[] | null;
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
 * - Title Treatment or Hafflix Sans display-xl headline, full unclamped synopsis.
 * - Action cluster (Play + More info OR preparing pill + ETA + progress).
 * - Zero AI Slop: No pulsing, no fake spinners, no weird gradients.
 */
export function Spotlight({ asset, job, chips: propChips, onOpenDetails, onOpenJob, onReady }: SpotlightProps) {
  const [treatmentFailed, setTreatmentFailed] = useState(false);
  const [treatmentLoaded, setTreatmentLoaded] = useState(false);
  const [treatmentTimedOut, setTreatmentTimedOut] = useState(false);
  const [heroSettled, setHeroSettled] = useState(false);
  const treatmentImgRef = useRef<HTMLImageElement | null>(null);

  const chips = propChips ?? asset?.spotlightChips ?? asset?.spotlight_chips ?? null;

  const isProcessing = !asset && Boolean(job);
  const title = asset?.title ?? job?.title ?? "";
  // Artwork fallback chain: backdrop first, then poster. On error we step
  // to the next source — text NEVER reveals over an empty card no matter
  // how slow the link is. Exhaustion lands on the Film placeholder
  // (TitleArtwork renders it for null src) instead of a timed force-show.
  const artSources = asset
    ? [asset.backdropUrl, asset.posterUrl].filter(Boolean) as string[]
    : [job?.backdropUrl, job?.posterUrl].filter(Boolean) as string[];
  const [artStep, setArtStep] = useState(0);
  const artSrc = artStep < artSources.length ? artSources[artStep] : null;
  useEffect(() => {
    setArtStep(0);
    readyFired.current = false;
    // No artwork at all: settle immediately onto the placeholder rather
    // than holding text hostage for images that don't exist.
    setHeroSettled(artSources.length === 0);
  }, [asset?.id, job?.id, artSources.length]);
  const posterUrl = artSrc;
  const treatmentUrl = asset?.titleTreatmentUrl ?? job?.titleTreatmentUrl ?? null;

  const handleTreatmentLoad = useCallback(() => {
    setTreatmentLoaded(true);
    setTreatmentFailed(false);
  }, []);

  const handleTreatmentError = useCallback(() => {
    setTreatmentFailed(true);
  }, []);

  // Reset treatment decode state ONLY when a new treatment URL actually changes
  const prevUrlRef = useRef(treatmentUrl);
  useEffect(() => {
    if (prevUrlRef.current !== treatmentUrl) {
      prevUrlRef.current = treatmentUrl;
      setTreatmentFailed(false);
      setTreatmentLoaded(false);
      setTreatmentTimedOut(false);
      if (treatmentImgRef.current?.complete && treatmentImgRef.current.naturalWidth > 0) {
        setTreatmentLoaded(true);
      }
    }
  }, [treatmentUrl]);

  // Synchronous cache check when ref attaches (cache-hot decode)
  const treatmentRef = useCallback((el: HTMLImageElement | null) => {
    treatmentImgRef.current = el;
    if (el?.complete && el.naturalWidth > 0) {
      setTreatmentLoaded(true);
      setTreatmentFailed(false);
    }
  }, []);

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
    heroSettled && (!treatmentUrl || treatmentFailed || treatmentLoaded || treatmentTimedOut);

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

  // Treatment stall fallback: hero art always exists (approved UX), but the
  // logo is optional. If it neither loads nor errors in 8s, allow reveal
  // with fallback text so hero+text can still reveal together — never wedge showAll
  // forever on a hung logo. But NEVER permanently disable the image if it loads later.
  useEffect(() => {
    if (!treatmentUrl || treatmentLoaded || treatmentFailed || treatmentTimedOut) return;
    const timer = window.setTimeout(() => setTreatmentTimedOut(true), 8000);
    return () => window.clearTimeout(timer);
  }, [treatmentUrl, treatmentLoaded, treatmentFailed, treatmentTimedOut]);

  if (!asset && !job) return null;

  return (
    <section
      aria-label={`Featured: ${title}`}
      className="relative w-full overflow-hidden rounded-[20px] bg-[#0A0A0A] shadow-[0_24px_80px_rgba(0,0,0,0.55)] sm:rounded-[24px]"
    >
      {/* Wireframe skeleton placeholder: visible while assets are decoding so there is NEVER an empty black state */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 z-0 transition-opacity duration-500 ease-out ${
          showAll ? "opacity-0" : "opacity-100"
        }`}
      >
        {/* Top-Right Skeleton Chips: Vertically stacked matching live geometry */}
        <div className="absolute top-4 right-4 sm:top-6 sm:right-6 md:top-8 md:right-8 lg:top-8 lg:right-10 z-20 flex flex-col items-end gap-2 sm:gap-2.5 pointer-events-none">
          <div className="h-[30px] sm:h-11 w-44 sm:w-56 rounded-[8px] bg-[#1C1C1C] animate-pulse" />
          <div className="h-[30px] sm:h-11 w-56 sm:w-72 rounded-[8px] bg-[#1C1C1C] animate-pulse" />
        </div>

        <div className="flex min-h-[440px] w-full flex-col justify-end px-5 pb-6 pt-16 sm:min-h-[560px] sm:px-8 sm:pb-8 md:px-10 lg:min-h-[75vh] lg:px-12 lg:pb-10 xl:px-14">
          <div className="w-full max-w-[620px] lg:max-w-[700px] space-y-4">
            <div className="h-[56px] sm:h-[96px] md:h-[128px] lg:h-[160px] w-3/4 max-w-[420px] rounded-md bg-[#1C1C1C] animate-pulse" />
            <div className="h-4 w-1/2 max-w-[260px] rounded bg-[#1C1C1C] animate-pulse" />
            <div className="space-y-2 pt-1 max-w-[560px]">
              <div className="h-4 w-full rounded bg-[#181818] animate-pulse" />
              <div className="h-4 w-[92%] rounded bg-[#181818] animate-pulse" />
              <div className="h-4 w-[65%] rounded bg-[#181818] animate-pulse" />
            </div>
            <div className="flex items-center gap-3 pt-3">
              <div className="h-11 sm:h-12 w-32 rounded-[8px] bg-[#222222] animate-pulse" />
              <div className="h-11 sm:h-12 w-28 rounded-[8px] bg-[#181818] animate-pulse" />
            </div>
          </div>
        </div>
      </div>

      {/* Layer 1: Real billboard content (Artwork + Scrims + Typography + Actions)
          Unified composite container: held at opacity-0 until showAll is true,
          then dissolves in as ONE complete picture so scrim overlays NEVER appear before or after artwork */}
      <div
        className={`relative z-10 transition-opacity duration-500 ease-out ${
          showAll ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        {/* Layer 0: Card-bleed backdrop artwork */}
        <div className="absolute inset-0">
          <TitleArtwork
            key={artSrc ?? "art-none"}
            src={posterUrl}
            title={title}
            layout="hero"
            eager
            dimmed={isProcessing}
            reveal={true}
            onLoad={() => setHeroSettled(true)}
            onError={() => {
              // Step the fallback chain; only settle when pixels exist
              // (or the chain is exhausted into the placeholder).
              if (artStep + 1 < artSources.length) {
                setArtStep(artStep + 1);
              } else {
                setArtStep(artSources.length);
                setHeroSettled(true);
              }
            }}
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

        {/* Top-Right Editorial Spotlight Chips: Vertically stacked for 100% layout consistency across all titles */}
        {chips && chips.length > 0 && (
          <div
            aria-label="Spotlight Highlights"
            className="absolute top-4 right-4 sm:top-6 sm:right-6 md:top-8 md:right-8 lg:top-8 lg:right-10 z-20 flex flex-col items-end gap-2 sm:gap-2.5 max-w-[calc(100%-32px)] sm:max-w-[480px] lg:max-w-[560px] pointer-events-none"
          >
            {chips.map((chip, idx) => (
              <div
                key={`${chip.text}-${idx}`}
                className="inline-flex items-center gap-2 sm:gap-2.5 rounded-[8px] border border-white/15 bg-black/60 px-3.5 py-1.5 sm:h-11 sm:px-4.5 sm:py-0 text-xs sm:text-sm font-medium text-white/95 backdrop-blur-md shadow-[0_4px_24px_rgba(0,0,0,0.6)] select-none max-w-full"
              >
                <ChipIcon name={chip.icon} />
                <span className="truncate">{chip.text}</span>
              </div>
            ))}
          </div>
        )}

        {/* Layer 2: Bottom-anchored content — gutters match rails/masthead */}
        <div className="relative z-10 flex min-h-[440px] w-full flex-col justify-end px-5 pb-6 pt-16 sm:min-h-[560px] sm:px-8 sm:pb-8 md:px-10 lg:min-h-[75vh] lg:px-12 lg:pb-10 xl:px-14">
          <div className="w-full max-w-[620px] lg:max-w-[700px]">
            {/* Layer 4 (Processing): Solid Preparing Status Pill — ZERO PULSE */}
            {isProcessing && job && (
              <div className="mb-4 inline-flex items-center gap-2 rounded-[8px] border border-[#333333] bg-[#1E1E1E] px-3.5 py-1.5 font-sans text-button-sm uppercase tracking-wider text-white shadow-lg">
                <span className="h-2 w-2 rounded-full bg-[#E60023] shrink-0" aria-hidden="true" />
                PREPARING · {stageUpper} · {percent}%
              </div>
            )}

            {/* Layer 3: Title Treatment — always laid out (no shift), revealed
                only once hero + logo have both decoded so they arrive together */}
            {treatmentUrl && !treatmentFailed ? (
              <div className="relative mb-3.5 sm:mb-4 h-[56px] sm:h-[96px] md:h-[128px] lg:h-[160px] max-w-[220px] sm:max-w-[360px] md:max-w-[440px] lg:max-w-[480px] flex items-end drop-shadow-[0_4px_16px_rgba(0,0,0,0.85)]">
                {!treatmentLoaded && (treatmentTimedOut || treatmentFailed) && (
                  <h1 className="line-clamp-2 max-w-[620px] font-display text-2xl sm:text-4xl md:text-5xl lg:text-display-xl font-semibold leading-[1.08] tracking-[-1.2px] text-white drop-shadow-[0_4px_20px_rgba(0,0,0,0.9)]">
                    {title}
                  </h1>
                )}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  ref={treatmentRef}
                  src={(treatmentUrl && optimizedTreatment(treatmentUrl, 640)) || treatmentUrl || ""}
                  alt={title}
                  width={480}
                  height={160}
                  draggable={false}
                  loading="eager"
                  fetchPriority="high"
                  decoding="async"
                  onLoad={handleTreatmentLoad}
                  onError={handleTreatmentError}
                  className={`max-h-[56px] sm:max-h-[96px] md:max-h-[128px] lg:max-h-[160px] w-auto max-w-full object-contain object-left transition-opacity duration-300 ${
                    treatmentLoaded ? "opacity-100" : "opacity-0"
                  }`}
                />
              </div>
            ) : (
              <div className="mb-3.5 sm:mb-4 min-h-[56px] sm:min-h-[96px] md:min-h-[128px] lg:min-h-[160px] flex items-end">
                <h1 className="line-clamp-2 max-w-[620px] font-display text-2xl sm:text-4xl md:text-5xl lg:text-display-xl font-semibold leading-[1.08] tracking-[-1.2px] text-white drop-shadow-[0_4px_20px_rgba(0,0,0,0.9)]">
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

      </div>
    </section>
  );
}
