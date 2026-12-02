"use client";

import React, { useState } from "react";
import { Bookmark, Film, Play, Trash2, X } from "lucide-react";
import { useQuery, useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { getViewerId } from "@/core/playback/watchState";
import { DialogShell } from "./primitives/DialogShell";
import { EmptyStage } from "./EmptyStage";
import { SkeletonImage } from "./primitives/SkeletonImage";
import { useTreatmentSourceMap } from "@/hooks/useTreatmentSource";
import type { LibraryAsset } from "@/types/v3";

interface WatchlistModalProps {
  open: boolean;
  onClose: () => void;
  onPlay: (asset: LibraryAsset, resumeAt?: number) => void;
  onOpenDetails: (asset: LibraryAsset) => void;
  assetsById: Map<string, LibraryAsset>;
}

export function WatchlistModal({
  open,
  onClose,
  onPlay,
  onOpenDetails,
  assetsById,
}: WatchlistModalProps) {
  const viewerId = getViewerId();
  const watchlist = useQuery(api.watchlist.list, { userId: viewerId });
  const removeMutation = useMutation(api.watchlist.remove);
  const [removingId, setRemovingId] = useState<string | null>(null);
  // Fresh versioned treatment-source URLs for items the READY-only
  // library payload doesn't cover (processing titles) — otherwise an
  // admin source swap stays stuck behind the optimizer cache.
  const liveSources = useTreatmentSourceMap(
    React.useMemo(
      () =>
        open
          ? (watchlist ?? [])
              .filter((item) => assetsById.has(item.assetId))
              .map((item) => item.assetId)
          : [],
      [open, watchlist, assetsById],
    ),
  );

  const handleRemove = async (e: React.MouseEvent, assetId: string) => {
    e.stopPropagation();
    setRemovingId(assetId);
    try {
      await removeMutation({ userId: viewerId, assetId });
    } finally {
      setRemovingId(null);
    }
  };

  const handlePlayClick = (e: React.MouseEvent, asset: LibraryAsset) => {
    e.stopPropagation();
    onClose();
    onPlay(asset, 0);
  };

  const handleCardClick = (asset: LibraryAsset) => {
    onClose();
    onOpenDetails(asset);
  };

  return (
    <DialogShell
      open={open}
      labelledBy="watchlist-dialog-title"
      width="xl"
      onClose={onClose}
      className="h-[76vh] max-h-[88vh] p-0 overflow-hidden"
    >
      {/* Flex layout lives on this inner wrapper — never on the <dialog>
          itself, or the closed dialog would paint inline (UA stylesheet
          hides dialog:not([open]) only when author display is untouched). */}
      <div className="flex h-full min-h-0 flex-col">
      {/* Header — layered title block, no divider lines (PublishedModal language) */}
      <div className="flex items-center justify-between px-6 py-5 sm:px-8">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-[8px] bg-[#E60023]/15 text-[#E60023] ring-1 ring-[#E60023]/30">
            <Bookmark className="h-5 w-5 fill-current" />
          </div>
          <div>
            <h2 id="watchlist-dialog-title" className="text-xl font-bold tracking-tight text-white sm:text-2xl">
              Watchlist
            </h2>
            <p className="text-xs text-[#8E8E8E] sm:text-sm">
              {watchlist ? `${watchlist.length} ${watchlist.length === 1 ? "title" : "titles"} queued` : "Loading queue…"}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close watchlist"
          className="flex h-8 w-8 items-center justify-center rounded-[8px] bg-white/5 text-[#A3A3A3] hover:bg-white/10 hover:text-white transition-colors"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Body content — single unified surface, flex-1 of the fixed dialog */}
      <div className="scrollbar-none flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-6 sm:px-8 bg-[#141414]">
        {watchlist === undefined ? (
          /* Static planes — images carry no loading animation */
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5" aria-hidden="true">
            {Array.from({ length: 10 }).map((_, i) => (
              <div key={i} className="sr-skeleton aspect-[2/3] w-full" />
            ))}
          </div>
        ) : watchlist.length === 0 ? (
          /* Cohesive Empty State using EmptyStage */
          <div className="m-auto w-full py-8">
            <EmptyStage kind="watchlist" onReset={onClose} />
          </div>
        ) : (
          /* Movie Poster Grid matching Screenroom Aesthetic */
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {watchlist.map((item) => {
              const localAsset = assetsById.get(item.assetId);
              const asset: LibraryAsset = localAsset ?? {
                id: item.assetId,
                title: item.movie.title,
                durationSeconds: (item.movie.runtimeMin ?? 100) * 60,
                posterUrl: item.movie.posterUrl ?? null,
                backdropUrl: item.movie.backdropUrl ?? null,
                releaseYear: item.movie.releaseYear ?? null,
                synopsis: item.movie.synopsis ?? null,
                genres: item.movie.genres ?? [],
                runtimeMin: item.movie.runtimeMin ?? null,
                masterManifestUrl: `/media/${item.assetId}/master.m3u8`,
                quality: {
                  resolution: "4K",
                  tierKey: "t2160",
                  hdr: null,
                  dolbyVision: false,
                  audioChannels: 6,
                  audioLabel: "5.1",
                  fps: 24,
                  languages: ["eng"],
                },
              };

              const isRemoving = removingId === item.assetId;
              // Original treatment-source poster (title baked in) first,
              // pipeline/TMDB poster only as fallback.
              const artSrc =
                liveSources[item.assetId] ??
                asset.titleTreatmentSourceUrl ??
                (localAsset ? `/media/${localAsset.id}/title-treatment-source.webp` : asset.posterUrl);

              return (
                <div
                  key={item.assetId}
                  onClick={() => handleCardClick(asset)}
                  className={`group relative aspect-[2/3] w-full cursor-pointer overflow-hidden rounded-[10px] bg-transparent ring-1 ring-white/[0.06] transition-all duration-200 hover:-translate-y-1 hover:ring-white/25 hover:shadow-[0_16px_36px_rgba(0,0,0,0.85)] ${
                    isRemoving ? "opacity-30 pointer-events-none" : ""
                  }`}
                >
                  {/* Original vertical treatment-source poster (skeleton-backed) */}
                  {artSrc ? (
                    <SkeletonImage
                      src={artSrc}
                      alt={asset.title}
                      sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 20vw"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center bg-[#1A1A1A] p-4 text-[#525252]">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src="/hafflix-logo.png"
                        alt=""
                        draggable={false}
                        className="max-h-8 max-w-full object-contain opacity-75"
                      />
                    </div>
                  )}

                  {/* Top Right Quick Remove Action */}
                  <div className="absolute top-2 right-2 z-10 opacity-0 group-hover:opacity-100 transition-opacity">
                    <button
                      type="button"
                      onClick={(e) => handleRemove(e, item.assetId)}
                      aria-label={`Remove ${asset.title} from watchlist`}
                      className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-black/70 text-[#A3A3A3] backdrop-blur-md transition-colors outline-none hover:bg-[#E60023] hover:text-white"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {/* Center Play Button on Hover */}
                  <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
                    <button
                      type="button"
                      onClick={(e) => handlePlayClick(e, asset)}
                      className="pointer-events-auto flex h-11 w-11 items-center justify-center rounded-full bg-white text-black shadow-2xl transition-transform outline-none hover:scale-110 active:scale-95"
                      title={`Play ${asset.title}`}
                    >
                      <Play className="h-4 w-4 fill-black translate-x-0.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      </div>
    </DialogShell>
  );
}
