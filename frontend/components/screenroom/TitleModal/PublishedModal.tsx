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
export function PublishedModal({ asset, isOpen, onClose, resumeLabel }: PublishedModalProps) {
  const router = useRouter();
  const viewerId = getViewerId();

  const isSavedQuery = useQuery(
    api.watchlist.isInWatchlist,
    asset?.id ? { userId: viewerId, assetId: asset.id } : "skip"
  );
  const toggleWatchlistMutation = useMutation(api.watchlist.toggle);

  const [optimisticSaved, setOptimisticSaved] = useState<boolean | null>(null);
  const isSaved = optimisticSaved !== null ? optimisticSaved : (isSavedQuery ?? false);

  useEffect(() => {
    setOptimisticSaved(null);
  }, [asset?.id]);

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

  // Exact Structural Wireframe Skeleton (CLS = 0)
  if (!asset) {
    return (
      <DialogShell open labelledBy="hx-details-title" width="lg" onClose={onClose}>
        <div
          className="relative flex max-h-[90vh] flex-col overflow-hidden overflow-y-auto scrollbar-none"
          aria-busy="true"
        >
          <p role="status" className="sr-only">
            Loading title details
          </p>

          {/* Hero Art wireframe */}
          <div className="relative h-[240px] sm:h-[300px] md:h-[360px] w-full shrink-0 overflow-hidden bg-[#121212]">
            <div className="absolute inset-0 bg-gradient-to-t from-[#141414] via-transparent to-transparent" />
          </div>

          {/* Modal content body skeleton (no dividers, overlaid on hero art) */}
          <div className="relative z-10 -mt-24 sm:-mt-30 md:-mt-36 px-6 sm:px-8 pb-8 space-y-4 sm:space-y-5" aria-hidden="true">
            {/* Title treatment and metadata group skeleton */}
            <div className="space-y-2 sm:space-y-2.5">
              <div className="h-10 sm:h-12 w-48 rounded bg-[#1C1C1C]" />
              <div className="flex flex-wrap gap-2">
                <div className="h-4 w-28 rounded bg-[#1E1E1E]" />
                <div className="h-6 w-14 rounded-full bg-[#1E1E1E]" />
                <div className="h-6 w-20 rounded-full bg-[#1E1E1E]" />
              </div>
            </div>
            {/* Action buttons skeleton */}
            <div className="flex gap-3">
              <div className="h-11 w-32 rounded-full bg-[#1E1E1E]" />
              <div className="h-11 w-11 rounded-full bg-[#1E1E1E]" />
            </div>
            {/* Compact qualification strip skeleton */}
            <div className="h-6 w-56 rounded-full bg-[#1C1C1C]" />
            <div className="space-y-2 max-w-[70ch]">
              <div className="h-4 w-full rounded bg-[#1E1E1E]" />
              <div className="h-4 w-[94%] rounded bg-[#1E1E1E]" />
              <div className="h-4 w-[85%] rounded bg-[#1E1E1E]" />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="h-24 rounded-[16px] bg-[#181818]" />
              ))}
            </div>
          </div>
        </div>
      </DialogShell>
    );
  }

  const prewarm = () => {
    preloadPlaybackSource(asset.id);
    router.prefetch(`/watch/${asset.id}`);
  };

  const duration = viewerDuration(asset.durationSeconds);
  const meta = [asset.releaseYear ? String(asset.releaseYear) : null, duration]
    .filter(Boolean)
    .join(" · ");

  const cast = (asset.cast ?? []).filter((m) => m && m.name).slice(0, 12);

  return (
    <DialogShell open={isOpen} labelledBy="hx-details-title" width="lg" onClose={onClose}>
      <div className="relative flex max-h-[90vh] flex-col overflow-hidden overflow-y-auto scrollbar-none">
        {/* Layer 2: Hero Header (Artwork only + Close button) */}
        <HeroArt
          src={asset.backdropUrl || asset.posterUrl}
          title={asset.title}
          onClose={onClose}
        />

        {/* Layer 3: Unified Single-Scroll Modal Body (Overlaid on lower hero image) */}
        <div className="relative z-10 -mt-24 sm:-mt-30 md:-mt-36 px-6 sm:px-8 pb-8 space-y-4 sm:space-y-5">
          {/* Title Treatment & Metadata Group — Overlaid on top of Hero Art */}
          <div className="space-y-2.5 sm:space-y-3">
            {/* Extracted Title Treatment Logo placed gracefully ABOVE metadata (identical to Spotlight) */}
            {asset.titleTreatmentUrl ? (
              <div className="max-h-[56px] sm:max-h-[72px] md:max-h-[84px] max-w-[280px] sm:max-w-[360px] md:max-w-[420px] flex items-end drop-shadow-[0_4px_16px_rgba(0,0,0,0.9)]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={asset.titleTreatmentUrl}
                  alt={asset.title}
                  draggable={false}
                  decoding="async"
                  className="max-h-[56px] sm:max-h-[72px] md:max-h-[84px] w-auto max-w-full object-contain object-left"
                />
                <h2 id="hx-details-title" className="sr-only">
                  {asset.title}
                </h2>
              </div>
            ) : (
              <h2
                id="hx-details-title"
                className="font-sans text-2xl sm:text-3xl md:text-4xl font-bold leading-tight tracking-tight text-white drop-shadow-[0_4px_16px_rgba(0,0,0,0.9)]"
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
              label={resumeLabel ?? "Play"}
              ariaLabel={resumeLabel ? `${resumeLabel}, ${asset.title}` : `Play ${asset.title}`}
              href={hrefForWatch(asset.id)}
              onPress={() => {
                prewarm();
                onClose();
              }}
              autoFocus
              leadingIcon="play"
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
                        className="h-14 w-14 rounded-full object-cover shadow-md mb-2"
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
