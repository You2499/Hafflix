"use client";

import React from "react";
import type { LibraryAsset } from "@/types/v3";
import type { ContinueItem } from "@/hooks/useContinueWatching";
import { watchRemaining } from "@/lib/catalog-selectors";
import { RailShell } from "./RailShell";
import { ResumeCard } from "./ResumeCard";

interface ResumeRailProps {
  items: ContinueItem[];
  assetsById: Map<string, LibraryAsset>;
  onOpenDetails: (asset: LibraryAsset) => void;
  onPlay: (asset: LibraryAsset, resumeAt: number) => void;
  playingId: string | null;
  onRemove: (assetId: string) => void;
  onRestore: (item: ContinueItem) => void;
}

export function ResumeRail({ items, assetsById, onOpenDetails, onPlay, playingId, onRemove }: ResumeRailProps) {
  const cards = items.flatMap((item) => {
    const localAsset = assetsById.get(item.asset_id);
    const asset: LibraryAsset | undefined = localAsset ?? (item.movie ? {
      id: item.asset_id,
      title: item.movie.title,
      durationSeconds: item.duration_seconds,
      posterUrl: item.movie.posterUrl ?? null,
      backdropUrl: item.movie.backdropUrl ?? null,
      releaseYear: item.movie.releaseYear ?? null,
      synopsis: item.movie.synopsis ?? null,
      genres: [],
      runtimeMin: item.movie.runtimeMin ?? Math.round(item.duration_seconds / 60),
      masterManifestUrl: `/media/${item.asset_id}/master.m3u8`,
      quality: {
        resolution: "1080p",
        tierKey: "1080p",
        hdr: null,
        dolbyVision: false,
        audioChannels: 2,
        audioLabel: "Stereo",
        fps: 24,
        languages: ["en"],
      },
    } : undefined);

    if (!asset) return [];

    // Story basis: credit-marked titles measure against creditsStart, not
    // the timeline tail; unmarked titles keep full-duration math.
    const storyEnd =
      asset.creditsStartSeconds != null && asset.creditsStartSeconds >= 0
        ? asset.creditsStartSeconds
        : item.duration_seconds;
    const basis = storyEnd > 0 ? storyEnd : item.duration_seconds;
    const fraction =
      basis > 0
        ? Math.max(0, Math.min(1, item.position_seconds / basis))
        : 0;

    // Next unwatched stinger while parked in the credits: the pill jumps
    // straight to its start instead of resuming the credits.
    let stingerJump: { label: string; at: number } | null = null;
    const stingers = (asset.postCreditStingers ?? []).filter(
      (s) => typeof s?.startSeconds === "number" && s.startSeconds >= 0,
    );
    if (
      asset.creditsStartSeconds != null &&
      asset.hasPostCredits === true &&
      stingers.length > 0 &&
      item.position_seconds >= asset.creditsStartSeconds
    ) {
      const idx = stingers.findIndex(
        (s) => (s.endSeconds ?? item.duration_seconds) > item.position_seconds,
      );
      if (idx >= 0) {
        stingerJump = {
          label: `Post Credit Scene ${idx + 1}`,
          at: Math.max(0, Math.floor(stingers[idx].startSeconds)),
        };
      }
    }

    return [{
      item,
      asset,
      fraction,
      percent: Math.round(fraction * 100),
      remaining: stingerJump ? stingerJump.label : watchRemaining(item.position_seconds, basis),
      resumeAt: Math.max(0, Math.floor(item.position_seconds - 5)),
      stingerJump,
    }];
  });

  if (cards.length === 0) return null;

  return (
    <RailShell title="Continue Watching" className="mt-5 sm:mt-6 md:mt-7">
      {cards.map(({ item, asset, fraction, percent, remaining, resumeAt }, index) => (
        <div key={item.asset_id} className="w-[220px] sm:w-[250px] md:w-[270px] lg:w-[280px] shrink-0 snap-start">
          <ResumeCard
            item={{ asset, fraction, percent, remaining, resumeAt }}
            onOpenDetails={onOpenDetails}
            onPlay={onPlay}
            playingId={playingId}
            onRemove={(assetId) => onRemove(assetId)}
            eager={index === 0}
          />
        </div>
      ))}
      <span className="sr-only" aria-live="polite">
        {cards.length} titles to continue
      </span>
    </RailShell>
  );
}
