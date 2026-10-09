"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Plus, RotateCcw, Star, X } from "lucide-react";
import { useQuery, useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { getViewerId } from "@/core/playback/watchState";
import { useAuth } from "@/components/auth/AuthProvider";
import type { LibraryAsset } from "@/types/v3";
import { preloadPlaybackSource } from "@/lib/playback-cache";
import { probeTitleBandwidth } from "@/lib/network-probe";
import { viewerDuration } from "@/lib/catalog-selectors";
import { optimizedTreatment } from "@/lib/treatment";
import { hrefForWatch } from "@/lib/watch-handoff";
import { Skel } from "@/components/primitives/Skeleton";
import { DialogShell } from "../primitives/DialogShell";
import { ActionButton } from "../primitives/ActionButton";
import { HeroArt } from "./HeroArt";
import { DeviceQualificationCard } from "./DeviceQualificationCard";

interface PublishedModalProps {
  asset: LibraryAsset | null;
  isOpen: boolean;
  onClose: () => void;
  onRestart: (asset: LibraryAsset) => void;
  /** Active Continue Watching row: the only case a restart shortcut means
      anything (otherwise it duplicates Play / Watch Again). */
  hasActiveProgress?: boolean;
  /** Next unwatched stinger jump — Resume follows it instead of resuming. */
  stingerJump?: { label: string; at: number } | null;
  onPrepareStingerJump?: (asset: LibraryAsset, at: number) => void;
  resumeLabel: string | null;
  resumeTimeLeft?: string | null;
  resumeFraction?: number | null;
  isCompleted?: boolean;
}

/**
 * Pure Single-Surface Title Details Modal with Spotlight-Style Skeleton Loading:
 * - EXACT same design language as Spotlight: simple normal blurred boxes (.hx-skel),
 *   no radial ambient glow, no text for title when treatment exists.
 * - Title treatment and hero image are in 100% lockstep (reveal together only when BOTH are ready).
 * - Progressive section-wise resolution:
 *     Section 1 (Hero & Actions): Reveals in sync once backdrop + title logo decode.
 *     Section 2 (Device Qualification): Resolves qualification chip strip.
 *     Section 3 (Synopsis): Reveals title overview.
 *     Section 4 (Featured Cast): Preloads actor avatars independently; holds its own
 *       skeleton until all images decode (or 2.5s safety timeout).
 * - Always-interactive circular Close button pinned at top-right z-40.
 * - Exact structural wireframe dimensions for zero layout shift (CLS = 0).
 */
export function PublishedModal({
  asset,
  isOpen,
  onClose,
  onRestart,
  hasActiveProgress,
  stingerJump,
  onPrepareStingerJump,
  resumeLabel,
  resumeTimeLeft,
  resumeFraction,
  isCompleted,
}: PublishedModalProps) {
  const router = useRouter();
  const viewerId = getViewerId();
  const { token } = useAuth();
  const createPlaybackTicket = useMutation(api.playback.createTicket);

  const isSavedQuery = useQuery(
    api.watchlist.isInWatchlist,
    asset?.id ? { userId: viewerId, assetId: asset.id } : "skip"
  );
  const toggleWatchlistMutation = useMutation(api.watchlist.toggle);

  const [optimisticSaved, setOptimisticSaved] = useState<boolean | null>(null);
  const [resolvedHeroSrc, setResolvedHeroSrc] = useState<string | null>(null);
  const [heroSettled, setHeroSettled] = useState(false);
  const [treatmentLoaded, setTreatmentLoaded] = useState(false);
  const [castSettled, setCastSettled] = useState(false);

  const isSaved = optimisticSaved !== null ? optimisticSaved : (isSavedQuery ?? false);

  // Reset state when title changes
  useEffect(() => {
    setOptimisticSaved(null);
    setResolvedHeroSrc(null);
    setHeroSettled(false);
    setTreatmentLoaded(false);
    setCastSettled(false);
  }, [asset?.id]);

  // Preload and verify hero backdrop artwork (backdrop first, fallback to poster)
  useEffect(() => {
    if (!isOpen || !asset) {
      setHeroSettled(false);
      setResolvedHeroSrc(null);
      return;
    }

    const sources = [asset.backdropUrl, asset.posterUrl].filter(Boolean) as string[];
    if (sources.length === 0) {
      setResolvedHeroSrc(null);
      setHeroSettled(true);
      return;
    }

    setHeroSettled(false);
    let cancelled = false;
    let step = 0;

    const trySource = () => {
      if (cancelled) return;
      if (step >= sources.length) {
        setResolvedHeroSrc(null);
        setHeroSettled(true);
        return;
      }

      const currentSrc = sources[step];
      const img = new window.Image();

      const onHeroSuccess = () => {
        if (!cancelled) {
          setResolvedHeroSrc(currentSrc);
          setHeroSettled(true);
        }
      };

      const onHeroFail = () => {
        if (!cancelled) {
          step += 1;
          trySource();
        }
      };

      img.onload = onHeroSuccess;
      img.onerror = onHeroFail;
      img.src = currentSrc;

      if (img.complete && img.naturalWidth > 0) {
        onHeroSuccess();
      }
    };

    trySource();

    return () => {
      cancelled = true;
    };
  }, [isOpen, asset?.id, asset?.backdropUrl, asset?.posterUrl]);

  // Preload and decode title treatment logo in lockstep with hero artwork
  useEffect(() => {
    if (!isOpen || !asset) {
      setTreatmentLoaded(false);
      return;
    }

    if (!asset.titleTreatmentUrl) {
      setTreatmentLoaded(true);
      return;
    }

    setTreatmentLoaded(false);
    let cancelled = false;

    const img = new window.Image();
    const onTreatmentDone = () => {
      if (!cancelled) setTreatmentLoaded(true);
    };

    img.onload = onTreatmentDone;
    img.onerror = onTreatmentDone;
    img.src = asset.titleTreatmentUrl;

    if (img.complete && img.naturalWidth > 0) {
      onTreatmentDone();
    }

    return () => {
      cancelled = true;
    };
  }, [isOpen, asset?.id, asset?.titleTreatmentUrl]);

  const cast = useMemo(
    () => (asset?.cast ?? []).filter((m) => m && m.name).slice(0, 12),
    [asset?.cast]
  );

  // Progressive Section 4 (Cast) Preload Guard:
  // Preloads all actor avatar images in memory before revealing the cast section.
  useEffect(() => {
    if (!isOpen || !asset) {
      setCastSettled(false);
      return;
    }

    if (cast.length === 0) {
      setCastSettled(true);
      return;
    }

    const urls = cast.map((m) => m.profileUrl).filter(Boolean) as string[];
    if (urls.length === 0) {
      setCastSettled(true);
      return;
    }

    let cancelled = false;
    let pending = urls.length;

    const onFinishOne = () => {
      if (cancelled) return;
      pending -= 1;
      if (pending <= 0) {
        setCastSettled(true);
      }
    };

    // Safety timeout: never hang cast skeleton for more than 2.5s
    const safetyTimer = window.setTimeout(() => {
      if (!cancelled) setCastSettled(true);
    }, 2500);

    urls.forEach((url) => {
      const img = new window.Image();
      img.onload = onFinishOne;
      img.onerror = onFinishOne;
      img.src = url;
      if (img.complete) {
        onFinishOne();
      }
    });

    return () => {
      cancelled = true;
      window.clearTimeout(safetyTimer);
    };
  }, [isOpen, asset?.id, cast]);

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
    if (!isOpen || !asset?.id) return;
    let cancelled = false;

    if (token) {
      createPlaybackTicket({ authToken: token, assetId: asset.id })
        .then(({ ticket }) => {
          if (cancelled) return;
          try {
            if (typeof sessionStorage !== "undefined") {
              sessionStorage.setItem(`hafflix_ticket_${asset.id}`, ticket);
            }
          } catch {
            // ignore
          }
          preloadPlaybackSource(asset.id, ticket);
          void probeTitleBandwidth(asset.id, ticket);
        })
        .catch(() => {
          if (!cancelled) void probeTitleBandwidth(asset.id);
        });
    } else {
      void probeTitleBandwidth(asset.id);
    }

    return () => {
      cancelled = true;
    };
  }, [isOpen, asset?.id, token, createPlaybackTicket]);

  if (!isOpen) return null;

  const prewarm = () => {
    if (!asset?.id) return;
    router.prefetch(`/watch/${asset.id}`);
    if (token) {
      void createPlaybackTicket({ authToken: token, assetId: asset.id })
        .then(({ ticket }) => {
          try {
            if (typeof sessionStorage !== "undefined") {
              sessionStorage.setItem(`hafflix_ticket_${asset.id}`, ticket);
            }
          } catch {
            // ignore
          }
          preloadPlaybackSource(asset.id, ticket);
        })
        .catch(() => undefined);
    }
  };

  const duration = asset ? viewerDuration(asset.durationSeconds) : null;
  const meta = [asset?.releaseYear ? String(asset.releaseYear) : null, duration]
    .filter(Boolean)
    .join(" · ");

  // Section 1 readiness: Hero artwork + Title logo resolved in lockstep
  const heroReady = Boolean(
    asset && heroSettled && (!asset.titleTreatmentUrl || treatmentLoaded)
  );

  return (
    <DialogShell open={isOpen} labelledBy="hx-details-title" width="lg" onClose={onClose}>
      <div className="relative flex max-h-[90vh] flex-col overflow-hidden overflow-y-auto scrollbar-none">
        {/* Always-accessible Close Button pinned Top-Right at z-40 */}
        <button
          type="button"
          onClick={onClose}
          aria-label={asset ? `Close details for ${asset.title}` : "Close title details"}
          className="sr-focusable absolute right-4 sm:right-5 top-4 sm:top-5 z-40 flex h-10 w-10 items-center justify-center rounded-[8px] border border-white/20 bg-black/60 text-white shadow-xl transition-all duration-150 ease-out hover:bg-white hover:text-black active:bg-white/80"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>

        {/* Layer 2: Hero Header (Backdrop Artwork with Simple Skeleton Wireframe — No Radial Glow) */}
        <div className="relative h-[240px] sm:h-[300px] md:h-[360px] w-full shrink-0 overflow-hidden bg-[#141414]">
          {/* Skeleton Hero Backdrop: visible while !heroReady */}
          <div
            aria-hidden="true"
            className={`absolute inset-0 transition-opacity duration-300 ease-out bg-[#141414] ${
              heroReady ? "opacity-0 pointer-events-none" : "opacity-100"
            }`}
          >
            {/* Subtle linear darkening veil toward the bottom */}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-48 sm:h-52 md:h-60 bg-gradient-to-t from-[#141414] via-[#141414]/70 to-transparent" />
          </div>

          {/* Settled Hero Artwork — revealed strictly in sync with heroReady */}
          {asset && (
            <div
              className={`absolute inset-0 transition-opacity duration-300 ease-out ${
                heroReady ? "opacity-100" : "opacity-0 pointer-events-none"
              }`}
            >
              <HeroArt
                src={resolvedHeroSrc}
                title={asset.title}
                reveal={heroReady}
              />
            </div>
          )}
        </div>

        {/* Layer 3: Unified Single-Scroll Modal Body (Overlaid on lower hero art) */}
        <div className="relative z-10 -mt-24 sm:-mt-30 md:-mt-36 px-6 sm:px-8 pb-8 space-y-4 sm:space-y-5">
          {/* Section 1: Title Treatment, Metadata & Action Cluster */}
          <div className="space-y-2.5 sm:space-y-3">
            {heroReady && asset ? (
              <>
                {/* Title Treatment Logo (or fallback H2 heading ONLY if asset has no logo URL) */}
                {asset.titleTreatmentUrl ? (
                  <div className="max-h-[56px] sm:max-h-[72px] md:max-h-[84px] max-w-[280px] sm:max-w-[360px] md:max-w-[420px] flex items-end drop-shadow-[0_4px_16px_rgba(0,0,0,0.9)]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={optimizedTreatment(asset.titleTreatmentUrl, 640) ?? asset.titleTreatmentUrl}
                      alt={asset.title}
                      width={420}
                      height={140}
                      draggable={false}
                      loading="eager"
                      fetchPriority="high"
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
                    className="font-display text-2xl sm:text-3xl md:text-4xl font-bold leading-tight tracking-tight text-white drop-shadow-[0_4px_16px_rgba(0,0,0,0.9)]"
                  >
                    {asset.title}
                  </h2>
                )}

                {/* Metadata: Year, Runtime, Star Rating & Genre Pills */}
                <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
                  {meta && (
                    <p className="tnum font-sans text-sm font-medium text-[#D4D4D4] drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]">
                      {meta}
                    </p>
                  )}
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
                          className="rounded-[6px] border border-[#2A2A2A] bg-[#1A1A1A] px-2.5 py-0.5 font-sans text-xs font-medium text-[#CCCCCC] shadow-sm transition-colors"
                        >
                          {genre}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                <h2 id="hx-details-title" className="sr-only">
                  {asset ? asset.title : "Loading title details"}
                </h2>
                {/* Skeleton Title Logo Placeholder (exact Spotlight blurred box — no text) */}
                <div className="h-[44px] sm:h-[56px] md:h-[64px] flex items-end">
                  <Skel className="h-10 sm:h-12 md:h-14 w-3/5 max-w-[340px] rounded-lg bg-[#222222]" />
                </div>
                {/* Skeleton Metadata Row */}
                <div className="flex items-center gap-2.5 pt-0.5">
                  <Skel className="h-4 w-32 rounded bg-[#1C1C1C]" />
                  <Skel className="h-5 w-16 rounded-full bg-[#1C1C1C]" />
                  <Skel className="h-5 w-20 rounded-full bg-[#1C1C1C]" />
                </div>
              </>
            )}
          </div>

          {/* Action Cluster (Play CTA + Watchlist Button) */}
          {heroReady && asset ? (
            <div className="flex items-center gap-3 pt-1">
              <ActionButton
                variant="play"
                size="lg"
                label={isCompleted ? "Watch Again" : (resumeLabel ?? "Play")}
                ariaLabel={`${isCompleted ? "Watch Again" : (resumeLabel ?? "Play")} ${asset.title}`}
                href={isCompleted || stingerJump ? undefined : hrefForWatch(asset.id)}
                onPress={() => {
                  if (isCompleted) {
                    // Completed titles restart from zero (new screening)
                    // instead of hydrating the finished tail and instantly
                    // ending. Uncompleted resumes keep the plain href.
                    onRestart(asset);
                    onClose();
                    return;
                  }
                  if (stingerJump) {
                    onPrepareStingerJump?.(asset, stingerJump.at);
                  }
                  prewarm();
                  onClose();
                }}
                autoFocus
                leadingIcon={isCompleted ? "replay" : "play"}
              />

              {hasActiveProgress && (
                <button
                  type="button"
                  onClick={() => onRestart(asset)}
                  aria-label={`Restart ${asset.title} from the beginning`}
                  className="sr-focusable flex h-11 w-11 sm:h-12 sm:w-12 items-center justify-center rounded-full border border-white/20 bg-[#1C1C1C] text-white transition-all duration-150 ease-out hover:border-white hover:bg-[#262626]"
                >
                  <RotateCcw className="h-5 w-5" />
                </button>
              )}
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
          ) : (
            <div className="flex items-center gap-3 pt-1">
              <Skel className="h-11 sm:h-12 w-32 rounded-[16px] bg-[#222222]" />
              <Skel className="h-11 w-11 sm:h-12 sm:w-12 rounded-full bg-[#1C1C1C]" />
            </div>
          )}

          {/* Resume progress row: rail-style rule + time left, below the CTA */}
          {heroReady && asset && !isCompleted && (resumeFraction != null || resumeTimeLeft != null) && (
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

          {/* Section 2: Device Qualification Card (Progressive) */}
          {heroReady && asset ? (
            <div className="transition-opacity duration-300 ease-out">
              <DeviceQualificationCard asset={asset} />
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <Skel className="h-6 w-14 rounded-full bg-[#1C1C1C]" />
              <Skel className="h-6 w-16 rounded-full bg-[#1C1C1C]" />
              <Skel className="h-6 w-24 rounded-full bg-[#1C1C1C]" />
              <Skel className="h-6 w-36 rounded-full bg-[#1C1C1C]" />
            </div>
          )}

          {/* Section 3: Synopsis (Progressive) */}
          {heroReady && asset ? (
            asset.synopsis ? (
              <div className="transition-opacity duration-300 ease-out">
                <h3 className="sr-only">Synopsis</h3>
                <p className="max-w-[72ch] font-sans text-base leading-relaxed text-[#D4D4D4]">
                  {asset.synopsis}
                </p>
              </div>
            ) : null
          ) : (
            <div className="space-y-2 pt-1 max-w-[72ch]">
              <Skel className="h-4 w-full rounded bg-[#181818]" />
              <Skel className="h-4 w-[92%] rounded bg-[#181818]" />
              <Skel className="h-4 w-[65%] rounded bg-[#181818]" />
            </div>
          )}

          {/* Section 4: Featured Cast (Independent progressive preload & reveal) */}
          {castSettled && asset ? (
            cast.length > 0 ? (
              <div className="transition-opacity duration-300 ease-out">
                <h3 className="sr-only">Featured Cast</h3>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3.5">
                  {cast.map((member) => (
                    <div
                      key={`${member.name}-${member.order}`}
                      className="flex flex-col items-center text-center p-3 rounded-[10px] border border-[#242424] bg-[#161616] transition-colors duration-150 hover:border-[#333333] hover:bg-[#1C1C1C]"
                    >
                      {member.profileUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={member.profileUrl}
                          alt={member.name}
                          loading="eager"
                          decoding="async"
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
            ) : null
          ) : (
            <div>
              <h3 className="sr-only">Featured Cast</h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3.5">
                {Array.from({ length: Math.min(cast.length || 6, 6) }).map((_, i) => (
                  <div
                    key={i}
                    className="flex flex-col items-center text-center p-3 rounded-[10px] border border-[#242424] bg-[#161616]"
                  >
                    <Skel className="h-14 w-14 rounded-full bg-[#222222] mb-2" />
                    <Skel className="h-3.5 w-20 rounded bg-[#1C1C1C]" />
                    <Skel className="h-3 w-14 rounded bg-[#181818] mt-1.5" />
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
