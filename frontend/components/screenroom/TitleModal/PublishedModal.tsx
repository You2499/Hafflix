"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Plus, Star } from "lucide-react";
import { useQuery, useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { getViewerId } from "@/core/playback/watchState";
import type { LibraryAsset } from "@/types/v3";
import { preloadPlaybackSource } from "@/lib/playback-cache";
import { probeTitleBandwidth } from "@/lib/network-probe";
import { viewerDuration } from "@/lib/catalog-selectors";
import { useDecodedImgRef } from "@/lib/img-ready";
import { hrefForWatch } from "@/lib/watch-handoff";
import { DialogShell } from "../primitives/DialogShell";
import { ActionButton } from "../primitives/ActionButton";
import { HeroArt } from "./HeroArt";
import { DeviceQualificationCard } from "./DeviceQualificationCard";

interface PublishedModalProps {
  asset: LibraryAsset | null;
  isOpen: boolean;
  onClose: () => void;
  resumeLabel: string | null;
  resumeTimeLeft?: string | null;
  resumeFraction?: number | null;
  isCompleted?: boolean;
}

/**
 * Pure Single-Surface Title Details Modal:
 * - NO tabs, NO sub-menus, NO stream specs ladder, NO metadata editor.
 * - NO horizontal dividers at all (<hr>, border-b, border-t, divide-y).
 * - Layer 0: 60% blur dark veil.
 * - Layer 1: 32px rounded window, #141414 surface, elevation shadows.
 * - Layer 2: Hero header with artwork, title treatment, Play CTA & Watchlist toggle.
 * - Layer 3: Main content plane with 32px internal padding and generous vertical rhythm.
 * - Device Playback Qualification Card integrated cleanly on main surface.
 * - Self-explanatory sections (no redundant "Synopsis" or "Cast" visual labels; sr-only for WCAG).
 * - Exact structural wireframe skeleton for CLS = 0.
 */
export function PublishedModal({ asset, isOpen, onClose, resumeLabel, resumeTimeLeft, resumeFraction, isCompleted }: PublishedModalProps) {
  const router = useRouter();
  const viewerId = getViewerId();

  const isSavedQuery = useQuery(
    api.watchlist.isInWatchlist,
    asset?.id ? { userId: viewerId, assetId: asset.id } : "skip"
  );
  const toggleWatchlistMutation = useMutation(api.watchlist.toggle);

  const [optimisticSaved, setOptimisticSaved] = useState<boolean | null>(null);
  const [treatmentLoaded, setTreatmentLoaded] = useState(false);
  const [treatmentFailed, setTreatmentFailed] = useState(false);
  const [heroSettled, setHeroSettled] = useState(false);
  const isSaved = optimisticSaved !== null ? optimisticSaved : (isSavedQuery ?? false);

  useEffect(() => {
    setOptimisticSaved(null);
    setTreatmentLoaded(false);
    setTreatmentFailed(false);
    setHeroSettled(false);
  }, [asset?.id]);

  // Treatment stall fallback (no force-show timer: dialog reveals only when
  // hero + treatment are both resolved, never text-over-empty).
  useEffect(() => {
    if (!asset?.titleTreatmentUrl || treatmentLoaded || treatmentFailed) return;
    const timer = window.setTimeout(() => setTreatmentFailed(true), 8000);
    return () => window.clearTimeout(timer);
  }, [asset?.id, asset?.titleTreatmentUrl, treatmentLoaded, treatmentFailed]);

  // Cache-hot treatment can decode before onLoad attaches — resolve on mount.
  const treatmentRef = useDecodedImgRef(
    () => setTreatmentLoaded(true),
    () => setTreatmentFailed(true),
  );

  const toggleWatchlist = async () => {
    if (!asset?.id) return;
    const nextState = !isSaved;
    setOptimisticSaved(nextState);

    try {
      await toggleWatchlistMutation({
        userId: viewerId,
        assetId: asset.id,
        movie: {
          title: asset.title,
          posterUrl: asset.posterUrl ?? undefined,
          backdropUrl: asset.backdropUrl ?? undefined,
          releaseYear: asset.releaseYear ?? undefined,
          runtimeMin: asset.runtimeMin ?? undefined,
          synopsis: asset.synopsis ?? undefined,
          genres: asset.genres ?? [],
        },
      });
    } catch {
      setOptimisticSaved(!nextState);
    }
  };

  useEffect(() => {
    if (isOpen && asset) {
      void probeTitleBandwidth(asset.id);
    }
  }, [isOpen, asset]);

  if (!isOpen) return null;

  // No skeleton mock: the dialog mounts only with real data, then the
  // whole body dissolves in one instant once art settles (or the safety
  // timer fires). Refresh-with-modal opens complete, never half-built.
  if (!asset) return null;

  const prewarm = () => {
    preloadPlaybackSource(asset.id);
    router.prefetch(`/watch/${asset.id}`);
  };

  const duration = viewerDuration(asset.durationSeconds);
  const meta = [asset.releaseYear ? String(asset.releaseYear) : null, duration]
    .filter(Boolean)
    .join(" · ");

  const cast = (asset.cast ?? []).filter((m) => m && m.name).slice(0, 12);

  // All-at-once: the whole body joins hero + treatment in one dissolve.
  // No timed force-show: stall stays hidden (dialog has its own skeleton
  // path via parent), never text-over-empty.
  const showAll =
    heroSettled && (!asset.titleTreatmentUrl || treatmentFailed || treatmentLoaded);

  return (
    <DialogShell open={isOpen} labelledBy="hx-details-title" width="lg" onClose={onClose}>
      <div
        className={`relative flex max-h-[90vh] flex-col overflow-hidden overflow-y-auto scrollbar-none transition-opacity duration-300 ease-out ${
          showAll ? "opacity-100" : "opacity-0"
        }`}
      >
        {/* Layer 2: Hero Header (skeleton-backed artwork + Close button) */}
        <HeroArt
          src={asset.backdropUrl || asset.posterUrl}
          title={asset.title}
          onClose={onClose}
          reveal={!asset.titleTreatmentUrl || treatmentFailed || treatmentLoaded}
          onLoad={() => setHeroSettled(true)}
          onError={() => setHeroSettled(true)}
        />

        {/* Layer 3: Unified Single-Scroll Modal Body (Overlaid on lower hero image) */}
        <div className="relative z-10 -mt-24 sm:-mt-30 md:-mt-36 px-6 sm:px-8 pb-8 space-y-4 sm:space-y-5">
          {/* Title Treatment & Metadata Group — Overlaid on top of Hero Art */}
          <div className="space-y-2.5 sm:space-y-3">
            {/* Extracted Title Treatment Logo — laid out always (no shift),
                revealed only once hero + logo have both decoded */}
            {asset.titleTreatmentUrl && !treatmentFailed ? (
              <div className="max-h-[56px] sm:max-h-[72px] md:max-h-[84px] max-w-[280px] sm:max-w-[360px] md:max-w-[420px] flex items-end drop-shadow-[0_4px_16px_rgba(0,0,0,0.9)]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={treatmentRef}
              src={asset.titleTreatmentUrl}
              alt={asset.title}
                  draggable={false}
                  decoding="async"
                  onLoad={() => setTreatmentLoaded(true)}
                  onError={() => setTreatmentFailed(true)}
                  className={`max-h-[56px] sm:max-h-[72px] md:max-h-[84px] w-auto max-w-full object-contain object-left transition-opacity duration-150 ease-out ${
                    heroSettled && treatmentLoaded ? "opacity-100" : "opacity-0"
                  }`}
                />
                <h2 id="hx-details-title" className="sr-only">
                  {asset.title}
                </h2>
              </div>
            ) : (
              <h2
                id="hx-details-title"
                className="font-display text-2xl sm:text-3xl md:text-4xl font-bold leading-tight tracking-tight text-white drop-shadow-[0_4px_16px_rgba(0,0,0,0.9)]"
              >
                {asset.title}
              </h2>
            )}

            {/* Metadata: Year, Runtime, Star Rating & Genre Pills */}
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
              {meta && <p className="tnum font-sans text-sm font-medium text-[#D4D4D4] drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]">{meta}</p>}
              {asset.voteAverage != null && Number.isFinite(asset.voteAverage) && (
                <span className="tnum inline-flex items-center gap-1 font-sans text-sm font-medium text-[#D4D4D4] drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]">
                  <Star className="h-3.5 w-3.5 fill-[#E60023] text-[#E60023]" aria-hidden="true" />
                  {asset.voteAverage.toFixed(1)}
                </span>
              )}

              {/* Genre Pills */}
              {asset.genres && asset.genres.length > 0 && (
                <div className="flex flex-wrap gap-2 sm:ml-2">
                  {asset.genres.map((genre) => (
                    <span
                      key={genre}
                      className="rounded-full bg-[#1C1C1C]/90 px-3 py-1 font-sans text-xs font-medium text-[#D4D4D4] shadow-md backdrop-blur-sm transition-colors"
                    >
                      {genre}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Action Cluster (Play CTA + Watchlist Button) — Below Title & Metadata */}
          <div className="flex items-center gap-3 pt-1">
            <ActionButton
              variant="play"
              size="lg"
              label={isCompleted ? "Watch Again" : (resumeLabel ?? "Play")}
              ariaLabel={`${isCompleted ? "Watch Again" : (resumeLabel ?? "Play")} ${asset.title}`}
              href={hrefForWatch(asset.id)}
              onPress={() => {
                prewarm();
                onClose();
              }}
              autoFocus
              leadingIcon={isCompleted ? "replay" : "play"}
            />

            <button
              type="button"
              onClick={toggleWatchlist}
              aria-label={isSaved ? `Remove ${asset.title} from watchlist` : `Save ${asset.title} to watchlist`}
              aria-pressed={isSaved}
              className={`sr-focusable flex h-11 w-11 sm:h-12 sm:w-12 items-center justify-center rounded-full border transition-all duration-150 ease-out ${
                isSaved
                  ? "border-transparent bg-[#E60023] text-white"
                  : "border-white/20 bg-[#1C1C1C] text-white hover:border-white hover:bg-[#262626]"
              }`}
            >
              {isSaved ? <Check className="h-5 w-5" /> : <Plus className="h-5 w-5" />}
            </button>
          </div>

          {/* Resume progress row: rail-style rule + time left, below the CTA */}
          {!isCompleted && (resumeFraction != null || resumeTimeLeft != null) && (
            <div className="flex w-full max-w-[420px] items-center gap-3 pt-1">
              {resumeFraction != null && (
                <span
                  aria-hidden="true"
                  className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-[#262626]"
                >
                  <span
                    className="block h-full rounded-full bg-[#E60023]"
                    style={{ width: `${Math.round(resumeFraction * 100)}%` }}
                  />
                </span>
              )}
              {resumeTimeLeft != null && (
                <span className="tnum shrink-0 font-sans text-xs font-medium text-[#8E8E8E]">
                  {resumeTimeLeft}
                </span>
              )}
            </div>
          )}

          {/* Client Device & Hardware Qualification Capsule */}
          <DeviceQualificationCard asset={asset} />

          {/* Synopsis (Self-explanatory, no redundant visual header) */}
          {asset.synopsis && (
            <div>
              <h3 className="sr-only">Synopsis</h3>
              <p className="max-w-[72ch] font-sans text-base leading-relaxed text-[#D4D4D4]">
                {asset.synopsis}
              </p>
            </div>
          )}

          {/* Featured Cast (Self-explanatory, no redundant visual header) */}
          {cast.length > 0 && (
            <div>
              <h3 className="sr-only">Featured Cast</h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3.5">
                {cast.map((member) => (
                  <div
                    key={`${member.name}-${member.order}`}
                    className="flex flex-col items-center text-center p-3 rounded-[16px] bg-[#181818]/90 transition-colors duration-150 hover:bg-[#1C1C1C]"
                  >
                    {member.profileUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={member.profileUrl}
                        alt={member.name}
                        loading="lazy"
                        draggable={false}
                        className="h-14 w-14 rounded-full bg-[#222222] object-cover shadow-md mb-2"
                      />
                    ) : (
                      <div
                        className="tnum flex h-14 w-14 items-center justify-center rounded-full bg-[#222222] font-sans text-lg font-semibold text-white/45 mb-2"
                        aria-hidden="true"
                      >
                        {member.name.charAt(0)}
                      </div>
                    )}
                    <p className="w-full truncate font-sans text-[13px] font-semibold text-white">
                      {member.name}
                    </p>
                    {member.character && (
                      <p className="w-full truncate font-sans text-[11px] text-[#8E8E8E] mt-0.5">
                        {member.character}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </DialogShell>
  );
}
