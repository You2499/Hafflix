"use client";

import React, { useMemo, useState } from "react";
import { History, RotateCcw, Trash2, X } from "lucide-react";
import { useQuery, useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { getViewerId } from "@/core/playback/watchState";
import { DialogShell } from "./primitives/DialogShell";
import { SkeletonImage } from "./primitives/SkeletonImage";
import { useTreatmentSourceMap } from "@/hooks/useTreatmentSource";
import type { LibraryAsset } from "@/types/v3";

interface ViewingHistoryModalProps {
  open: boolean;
  onClose: () => void;
  onRestart: (asset: LibraryAsset) => void;
  onOpenDetails: (asset: LibraryAsset) => void;
  assetsById: Map<string, LibraryAsset>;
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  if (m < 60) return `${m}:${s.toString().padStart(2, "0")}`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return `${h}h ${remM}m`;
}

function getDateGroupLabel(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const DAY_MS = 24 * 60 * 60 * 1000;

  if (timestamp >= startOfToday) return "Today";
  if (timestamp >= startOfToday - DAY_MS) return "Yesterday";
  // Older entries head under their calendar date — no buckets, no times.
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

export function ViewingHistoryModal({
  open,
  onClose,
  onRestart,
  onOpenDetails,
  assetsById,
}: ViewingHistoryModalProps) {
  const viewerId = getViewerId();
  const historyItems = useQuery(api.history.list, { userId: viewerId });
  const continueItems = useQuery(api.continueWatching.list, open ? { userId: viewerId } : "skip");
  const removeMutation = useMutation(api.history.remove);
  const clearAllMutation = useMutation(api.history.clearAll);

  // Live screening state: a history row with an active continue row is a
  // rewatch in progress, not a finished title — badge accordingly so one
  // title never reads completed and watching at once.
  const watchingIds = useMemo(() => {
    const ids = new Set<string>();
    for (const item of continueItems ?? []) {
      if (!item.completed && item.position_seconds > 30) ids.add(item.assetId);
    }
    return ids;
  }, [continueItems]);

  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  // Fresh versioned treatment-source URLs for items the READY-only
  // library payload doesn't cover — same optimizer-cache staleness as
  // Watchlist after an admin source swap.
  const liveSources = useTreatmentSourceMap(
    useMemo(
      () =>
        open
          ? (historyItems ?? [])
              .filter((item) => assetsById.has(item.assetId))
              .map((item) => item.assetId)
          : [],
      [open, historyItems, assetsById],
    ),
  );

  // Group items by date header, most recent group first. Labels are
  // dynamic calendar dates (not fixed buckets), so groups sort by their
  // latest watched timestamp.
  const grouped = useMemo(() => {
    if (!historyItems) return [];
    const map = new Map<string, { label: string; latest: number; items: typeof historyItems }>();

    for (const item of historyItems) {
      const label = getDateGroupLabel(item.watchedAt);
      const existing = map.get(label);
      if (existing) {
        existing.items.push(item);
        existing.latest = Math.max(existing.latest, item.watchedAt);
      } else {
        map.set(label, { label, latest: item.watchedAt, items: [item] });
      }
    }

    return [...map.values()]
      .map((group) => ({
        ...group,
        items: [...group.items].sort((a, b) => b.watchedAt - a.watchedAt),
      }))
      .sort((a, b) => b.latest - a.latest);
  }, [historyItems]);

  const handleClearAll = async () => {
    setClearing(true);
    try {
      await clearAllMutation({ userId: viewerId });
      setConfirmClear(false);
    } finally {
      setClearing(false);
    }
  };

  const handleRemoveItem = async (e: React.MouseEvent, assetId: string) => {
    e.stopPropagation();
    await removeMutation({ userId: viewerId, assetId });
  };

  const handlePlayAgain = (e: React.MouseEvent, asset: LibraryAsset) => {
    e.stopPropagation();
    onClose();
    onRestart(asset);
  };

  return (
    <DialogShell
      open={open}
      labelledBy="history-dialog-title"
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
            <History className="h-5 w-5" />
          </div>
          <div>
            <h2 id="history-dialog-title" className="text-xl font-bold tracking-tight text-white sm:text-2xl">
              Viewing History
            </h2>
            <p className="text-xs text-[#8E8E8E] sm:text-sm">
              {historyItems
                ? `${historyItems.length} ${historyItems.length === 1 ? "title" : "titles"} completed`
                : "Loading history…"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {historyItems && historyItems.length > 0 && (
            <>
              {!confirmClear ? (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="rounded-[6px] border border-[#333333] px-3 py-1.5 font-sans text-xs font-medium text-[#A3A3A3] transition-colors hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-400"
                >
                  Clear All History
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleClearAll}
                    disabled={clearing}
                    className="rounded-[6px] bg-[#E60023] px-3 py-1.5 font-sans text-xs font-semibold text-white transition-colors hover:bg-[#CC001F] disabled:opacity-50"
                  >
                    {clearing ? "Clearing…" : "Confirm"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="rounded-[6px] border border-[#333333] px-3 py-1.5 font-sans text-xs font-medium text-[#888888] hover:text-white"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </>
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label="Close history"
            className="flex h-8 w-8 items-center justify-center rounded-[8px] border border-[#2C2C2C] bg-[#1A1A1A] text-[#A3A3A3] hover:border-[#383838] hover:bg-[#222222] hover:text-white transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Body Content — single unified surface, flex-1 of the fixed dialog */}
      <div className="scrollbar-none flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-6 sm:px-8 bg-[#141414]">
        {historyItems === undefined ? (
          /* Static planes — images carry no loading animation */
          <div className="space-y-4" aria-hidden="true">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="sr-skeleton h-20 w-full" />
            ))}
          </div>
        ) : historyItems.length === 0 ? (
          /* Empty State */
          <div className="m-auto flex w-full min-h-[40vh] flex-col items-center justify-center text-center py-12 select-none">
            <div className="flex h-16 w-16 items-center justify-center rounded-[12px] bg-[#161616] border border-[#242424] text-[#8E8E8E] shadow-lg mb-4">
              <History className="h-8 w-8 stroke-1 text-[#8E8E8E]" />
            </div>
            <h3 className="font-sans text-[22px] font-semibold tracking-[-0.3px] text-white">
              No completed screenings yet.
            </h3>
            <p className="mt-2 max-w-[42ch] font-sans text-sm leading-relaxed text-[#8E8E8E]">
              Movies you watch to completion will be recorded in this screening ledger with completion timestamps.
            </p>
          </div>
        ) : (
          /* Grouped history — borderless rows; the hover wash alone
             creates separation, no divider lines. Poster, title + runtime,
             Watch Again and Delete all share one row. No timestamps
             anywhere; the group header carries the date. */
          <div className="space-y-8">
              {grouped.map((group) => (
              <div key={group.label} className="space-y-2 pt-2 first:pt-0">
                <span className="block font-sans text-xs font-semibold uppercase tracking-wider text-[#8E8E8E]">
                  {group.label}
                </span>

                <div className="space-y-3">
                  {group.items.map((item) => {
                    const localAsset = assetsById.get(item.assetId);
                    const asset: LibraryAsset = localAsset ?? {
                      id: item.assetId,
                      title: item.movie.title,
                      durationSeconds: item.duration_seconds,
                      posterUrl: item.movie.posterUrl ?? null,
                      backdropUrl: null,
                      releaseYear: item.movie.releaseYear ?? null,
                      synopsis: null,
                      genres: [],
                      runtimeMin: item.movie.runtimeMin ?? Math.round(item.duration_seconds / 60),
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

                    // Vertical treatment-source poster first, pipeline/TMDB
                    // poster only as fallback — same artwork order as Watchlist.
                    const artSrc =
                      liveSources[item.assetId] ??
                      asset.titleTreatmentSourceUrl ??
                      (localAsset ? `/media/${localAsset.id}/title-treatment-source.webp` : asset.posterUrl);
                    const rewatching = watchingIds.has(item.assetId);

                    return (
                      <div
                        key={item._id}
                        onClick={() => {
                          onClose();
                          onOpenDetails(asset);
                        }}
                        className="group flex cursor-pointer items-center gap-4 rounded-[10px] px-3 py-2.5 transition-colors duration-200 ease-out hover:bg-white/[0.06]"
                      >
                        {/* Vertical poster */}
                        <div className="relative aspect-[2/3] h-24 w-16 shrink-0 overflow-hidden rounded-[8px] bg-[#141414] ring-1 ring-white/[0.06]">
                          {artSrc ? (
                            <SkeletonImage
                              src={artSrc}
                              alt={asset.title}
                              sizes="80px"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center bg-[#1A1A1A] p-2 text-[#525252]">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src="/hafflix-logo.png"
                                alt=""
                                draggable={false}
                                className="max-h-5 max-w-full object-contain opacity-75"
                              />
                            </div>
                          )}
                        </div>

                        {/* Title + runtime (+ live rewatch state) */}
                        <div className="min-w-0 flex-1">
                          <h4 className="truncate font-sans text-sm sm:text-base font-semibold text-white">
                            {asset.title}
                          </h4>
                          <p className="mt-1 font-sans text-xs text-[#8E8E8E]">
                            {formatDuration(item.duration_seconds)}
                          </p>
                          {rewatching && (
                            <p className="mt-0.5 flex items-center gap-1.5 font-sans text-[11px] font-medium text-emerald-400">
                              <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                              Rewatching Now
                            </p>
                          )}
                        </div>

                        {/* Watch Again + Delete — same row */}
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => handlePlayAgain(e, asset)}
                            className="sr-focusable flex h-8 items-center gap-1.5 rounded-[6px] bg-white px-3 font-sans text-xs font-semibold text-black transition-colors hover:bg-[#E8E8E8]"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span className="hidden sm:inline">Watch Again</span>
                          </button>

                          <button
                            type="button"
                            onClick={(e) => handleRemoveItem(e, item.assetId)}
                            className="sr-focusable flex h-8 w-8 items-center justify-center rounded-[6px] border border-[#2E2E2E] text-[#737373] transition-colors hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-400"
                            aria-label="Remove from history"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      </div>
    </DialogShell>
  );
}
