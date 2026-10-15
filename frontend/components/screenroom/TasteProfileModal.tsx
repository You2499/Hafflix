"use client";

import React, { useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { DialogShell } from "./primitives/DialogShell";
import { useAuth } from "@/components/auth/AuthProvider";
import { getAvatarInitial } from "@/components/auth/ProfileAvatar";
import { renderChipIcon } from "@/lib/chip-icons";
import { affinityRank, heroReasons, tasteHeadline } from "@/lib/taste-profile";
import { scoreSpotlightCandidate, type SpotlightContext } from "@/lib/catalog-selectors";
import { TunerSection } from "./TunerSection";
import type { LibraryAsset } from "@/types/v3";

interface TasteProfileModalProps {
  open: boolean;
  onClose: () => void;
  library: LibraryAsset[];
  tasteVector: number[] | undefined;
  completedIds: string[];
  continueIds: Set<string>;
  heroAsset: LibraryAsset | null;
  spotlightCtx: SpotlightContext;
  tasteLoading?: boolean;
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-[#777777]">
      {children}
    </p>
  );
}

/** Chip B icon straight from the title's live spotlight data (never hardcoded). */
function chipBIcon(asset: LibraryAsset): string {
  const chips = asset.spotlightChips ?? asset.spotlight_chips ?? [];
  return chips[1]?.icon || "sparkles";
}

/**
 * Hafflix Intelligence — the viewer's taste, decoded with taste. Raw vectors
 * and point math stay under the surface; what shows is an elegant read of
 * the profile: what they love, what matches next, and why the spotlight
 * chose tonight's hero.
 */
export function TasteProfileModal({
  open,
  onClose,
  library,
  tasteVector,
  completedIds,
  continueIds,
  heroAsset,
  spotlightCtx,
  tasteLoading = false,
}: TasteProfileModalProps) {
  const { liveUser, session } = useAuth();
  const username = liveUser?.username ?? session?.username ?? "Profile";

  const completed = useMemo(() => {
    const set = new Set(completedIds);
    return library.filter((a) => set.has(a.id));
  }, [library, completedIds]);

  const topMatches = useMemo(
    () => affinityRank(library, tasteVector, 3, new Set(completedIds)),
    [library, tasteVector, completedIds],
  );

  const headline = useMemo(
    () => tasteHeadline(topMatches, completed.length),
    [topMatches, completed.length],
  );

  const heroWhy = useMemo(() => {
    if (!heroAsset) return [];
    return heroReasons(
      scoreSpotlightCandidate(heroAsset, library, continueIds, spotlightCtx).parts,
    );
  }, [heroAsset, library, continueIds, spotlightCtx]);

  // Header glyph: fixed sparkles mark for Hafflix Intelligence.
  const headerIcon = "sparkles";

  const hasTaste = tasteVector && tasteVector.length > 0 && completed.length > 0;

  // Tabs keep BOTH panels mounted (hidden, never unmounted) so the Tuner
  // deck preserves feed, votes and scroll state across tab switches.
  const [tab, setTab] = useState<"personal" | "tuner">("personal");
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollTop = () => scrollRef.current?.scrollTo({ top: 0 });

  // Personal depth, derived from props already in hand — no new plumbing.
  const watchingCount = useMemo(() => {
    const done = new Set(completedIds);
    let n = 0;
    for (const a of library) {
      if (continueIds.has(a.id) && !done.has(a.id)) n++;
    }
    return n;
  }, [library, continueIds, completedIds]);

  const topGenres = useMemo(() => {
    const freq = new Map<string, number>();
    for (const a of completed) {
      for (const g of a.genres ?? []) {
        const name = g.trim();
        if (name) freq.set(name, (freq.get(name) ?? 0) + 1);
      }
    }
    return [...freq.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5).map(([name]) => name);
  }, [completed]);

  const topShelves = useMemo(() => {
    const freq = new Map<string, number>();
    for (const a of completed) {
      const shelf = (a.thematicRails?.[0] ?? a.thematic_rails?.[0] ?? "").trim();
      if (shelf) freq.set(shelf, (freq.get(shelf) ?? 0) + 1);
    }
    return [...freq.entries()].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([name]) => name);
  }, [completed]);

  const avgBar = useMemo(() => {
    const votes = completed
      .map((a) => a.voteAverage)
      .filter((v): v is number => typeof v === "number" && v > 0);
    if (votes.length === 0) return null;
    return votes.reduce((s, v) => s + v, 0) / votes.length;
  }, [completed]);

  return (
    <DialogShell
      open={open}
      labelledBy="taste-dialog-title"
      width="sm"
      onClose={onClose}
      className="h-[86vh] max-h-[92vh] p-0 overflow-hidden"
    >
      <div className="flex h-full min-h-0 flex-col">
        {/* Header — layered title block (Watchlist language) */}
        <div className="flex items-center justify-between px-6 py-5 sm:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-[8px] bg-white/5 ring-1 ring-white/10">
              {renderChipIcon(headerIcon, "h-5 w-5")}
            </div>
            <div>
              <h2 id="taste-dialog-title" className="text-xl font-bold tracking-tight text-white sm:text-2xl">
                Hafflix Intelligence
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close taste profile"
            className="flex h-8 w-8 items-center justify-center rounded-[8px] bg-white/5 text-[#A3A3A3] hover:bg-white/10 hover:text-white transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs — Personal read, Tuner probe. Full width, instant switch, no motion. */}
        <div className="shrink-0 px-6 sm:px-8">
          <div className="flex h-10 w-full items-center gap-1 rounded-[12px] border border-[#2C2C2C] bg-[#121212] p-1 shadow-sm">
            {(
              [
                ["personal", "Personal"],
                ["tuner", "Tuner v2"],
              ] as const
            ).map(([id, label]) => {
              const active = tab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  aria-selected={active}
                  role="tab"
                  className={`flex h-full flex-1 items-center justify-center rounded-[8px] font-sans text-xs transition-all duration-150 ${
                    active
                      ? "bg-[#282828] font-semibold text-white shadow-sm"
                      : "font-medium text-[#888888] hover:bg-white/[0.04] hover:text-white"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div
          ref={scrollRef}
          className="scrollbar-none flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto bg-[#141414] px-6 pt-6 sm:px-8"
        >
          {/* Personal — the taste read. Stays mounted across tab switches. */}
          <div className={tab === "personal" ? "flex flex-col gap-6 pb-6" : "hidden"}>
            {/* Profile */}
            <div className="flex items-center gap-3.5">
              <div
                aria-hidden="true"
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#242424] font-sans text-lg font-bold text-white ring-1 ring-white/10"
              >
                {getAvatarInitial(username)}
              </div>
              <div className="min-w-0">
                <p className="truncate font-sans text-[15px] font-semibold capitalize text-white">
                  {username}
                </p>
                <p className="font-display text-xl sm:text-2xl font-semibold leading-tight tracking-[-0.5px] text-white">
                  {headline ?? "Still getting to know you"}
                </p>
              </div>
            </div>

            {tasteLoading ? (
              <div className="space-y-3" aria-label="Loading taste profile">
                <div className="sr-skeleton h-12 w-full" />
                <div className="sr-skeleton h-16 w-full" />
                <div className="sr-skeleton h-16 w-full" />
              </div>
            ) : !hasTaste ? (
              <p className="max-w-[60ch] font-sans text-sm leading-relaxed text-[#A8A8A8]">
                Finish a film to activate your taste profile.
              </p>
            ) : (
              <>
                {/* Standing — finished / watching / bar */}
                <div>
                  <SectionLabel>Your standing</SectionLabel>
                  <div className="grid grid-cols-3 gap-2.5">
                    <div className="rounded-[10px] border border-[#282828] bg-[#1A1A1A] px-3 py-2.5">
                      <p className="tnum text-lg font-semibold text-white">{completed.length}</p>
                      <p className="mt-0.5 font-sans text-[11px] text-[#888888]">Finished</p>
                    </div>
                    <div className="rounded-[10px] border border-[#282828] bg-[#1A1A1A] px-3 py-2.5">
                      <p className="tnum text-lg font-semibold text-white">{watchingCount}</p>
                      <p className="mt-0.5 font-sans text-[11px] text-[#888888]">Watching</p>
                    </div>
                    <div className="rounded-[10px] border border-[#282828] bg-[#1A1A1A] px-3 py-2.5">
                      <p className="tnum text-lg font-semibold text-white">
                        {avgBar !== null ? avgBar.toFixed(1) : "—"}
                      </p>
                      <p className="mt-0.5 font-sans text-[11px] text-[#888888]">Your bar</p>
                    </div>
                  </div>
                </div>

                {/* Because you finished — vertical title-treatment-source, no icons */}
                {completed.length > 0 && (
                  <div>
                    <SectionLabel>Because you finished</SectionLabel>
                    <div className="flex flex-wrap gap-2.5">
                      {completed.map((a) => {
                        const artSrc =
                          a.titleTreatmentSourceUrl ??
                          (a.id ? `/media/${a.id}/title-treatment-source.webp` : null) ??
                          a.posterUrl;
                        return (
                          <span
                            key={a.id}
                            className="inline-flex max-w-full items-center gap-2 rounded-[8px] border border-[#2C2C2C] bg-[#1A1A1A] py-1 pl-1 pr-3"
                          >
                            {artSrc ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={artSrc}
                                alt=""
                                loading="lazy"
                                className="h-9 w-6 rounded-[5px] object-cover"
                              />
                            ) : (
                              <span className="flex h-9 w-6 items-center justify-center rounded-[5px] bg-[#242424] text-[10px] text-[#777777]">
                                {a.title.charAt(0)}
                              </span>
                            )}
                            <span className="truncate font-sans text-[13px] font-medium text-white">
                              {a.title}
                            </span>
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Top matches */}
                {topMatches.length > 0 && (
                  <div>
                    <SectionLabel>Your top matches right now</SectionLabel>
                    <div className="space-y-2.5">
                      {topMatches.map(({ asset, affinity }) => (
                        <div key={asset.id} className="flex items-center gap-3">
                          {renderChipIcon(chipBIcon(asset), "h-4 w-4 shrink-0")}
                          <span className="w-44 shrink-0 truncate font-sans text-[13px] text-[#D4D4D4]">
                            {asset.title}
                          </span>
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#242424]">
                            <div
                              className="h-full rounded-full bg-emerald-500/80"
                              style={{ width: `${Math.round(affinity * 100)}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Shelves + genres you live on */}
                {(topShelves.length > 0 || topGenres.length > 0) && (
                  <div>
                    <SectionLabel>Where your taste lives</SectionLabel>
                    {topShelves.length > 0 && (
                      <div className="mb-2 flex flex-wrap gap-2">
                        {topShelves.map((shelf) => (
                          <span
                            key={shelf}
                            className="inline-flex items-center rounded-[8px] border border-white/15 bg-black/60 px-3 py-1.5 font-sans text-xs font-medium text-white/95"
                          >
                            {shelf}
                          </span>
                        ))}
                      </div>
                    )}
                    {topGenres.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {topGenres.map((genre) => (
                          <span
                            key={genre}
                            className="rounded-[6px] border border-[#2A2A2A] bg-[#1E1E1E] px-1.5 py-0.5 font-sans text-[11px] text-[#B0B0B0]"
                          >
                            {genre}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Why this spotlight */}
                {heroAsset && heroWhy.length > 0 && (
                  <div>
                    <SectionLabel>Why tonight&apos;s spotlight</SectionLabel>
                    <p className="mb-2.5 font-sans text-[15px] font-semibold text-white">
                      {heroAsset.title}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {heroWhy.map((reason) => (
                        <span
                          key={reason}
                          className="inline-flex items-center gap-1.5 rounded-[8px] border border-white/15 bg-black/60 px-3 py-1.5 font-sans text-xs font-medium text-white/95"
                        >
                          {reason}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Tuner — the acquisition probe. Stays mounted (deck, votes and
              scroll state survive tab switches). Votes feed only Acquisition
              Radar + Tuner display, never catalog taste. */}
          <div className={tab === "tuner" ? "flex flex-col" : "hidden"}>
            <TunerSection onAdvance={scrollTop} />
          </div>
        </div>
      </div>
    </DialogShell>
  );
}
