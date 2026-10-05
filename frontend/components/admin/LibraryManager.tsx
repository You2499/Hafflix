"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Check, Copy, Film, Info, Play, Sparkles, Trash2, X } from "lucide-react";
import { QualityBadges } from "../library/QualityBadges";
import type { LibraryAsset } from "@/types/v3";
import { formatDuration } from "@/lib/formatters";
import { apiFetch } from "@/lib/api-client";
import { ConfirmationModal } from "./ConfirmationModal";
import { SkeletonTable } from "@/components/primitives/Skeleton";

interface SyncHealth {
  tracks: Array<{ rendition_id: string; kind: string; duration_seconds: number }>;
  spread_seconds: number;
  passed: boolean;
}

interface LibraryManagerProps {
  library: LibraryAsset[];
  onDeleteMovie: (assetId: string, title: string) => Promise<void>;
  onSetSpotlight?: (assetId: string | null) => Promise<void>;
  isLoading?: boolean;
}

export const LibraryManager: React.FC<LibraryManagerProps> = ({
  library,
  onDeleteMovie,
  onSetSpotlight,
  isLoading = false,
}) => {
  const [inspectingAsset, setInspectingAsset] = useState<LibraryAsset | null>(null);
  const [deletingAsset, setDeletingAsset] = useState<LibraryAsset | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [linkReachable, setLinkReachable] = useState<Record<string, boolean>>({});
  // A/V sync health per title (sample-exact spread across packaged tracks).
  // Fetched once per library change — never polled — with the backend's
  // mtime-keyed cache making repeat visits cheap.
  const [syncHealth, setSyncHealth] = useState<Record<string, SyncHealth> | null>(null);
  useEffect(() => {
    if (library.length === 0) {
      setSyncHealth(null);
      return;
    }
    let cancelled = false;
    apiFetch<Record<string, SyncHealth>>("/api/v3/library/sync-health", {}, 1, 200)
      .then((data) => {
        if (!cancelled) setSyncHealth(data);
      })
      .catch(() => {
        if (!cancelled) setSyncHealth({});
      });
    return () => {
      cancelled = true;
    };
  }, [library]);

  const copyText = (url: string) => {
    navigator.clipboard.writeText(url).then(() => {
      setCopiedUrl(url);
      setTimeout(() => setCopiedUrl(null), 2000);
    });
  };

  const inspectorLinks = useMemo(
    () =>
      inspectingAsset
        ? [
            { label: "Master list", url: inspectingAsset.masterManifestUrl },
            { label: "HD", url: `/media/${inspectingAsset.id}/master-h264-sdr.m3u8` },
            { label: "Full HD", url: `/media/${inspectingAsset.id}/master-hevc-sdr.m3u8` },
            { label: "4K HDR", url: `/media/${inspectingAsset.id}/master-hevc-hdr10.m3u8` },
            { label: "Dolby Vision", url: `/media/${inspectingAsset.id}/master-dolby-vision-p8.m3u8` },
            { label: "Dolby Vision (legacy)", url: `/media/${inspectingAsset.id}/master-dolby-vision-p5.m3u8` },
            { label: "Rewind index", url: `/media/${inspectingAsset.id}/trickplay/iframe.m3u8` },
            { label: "Thumbnails", url: `/media/${inspectingAsset.id}/thumbnails/thumbs.vtt` },
          ]
        : [],
    [inspectingAsset]
  );

  useEffect(() => {
    if (inspectorLinks.length === 0) {
      setLinkReachable({});
      return;
    }
    const urls = inspectorLinks.map((item) => item.url);
    let cancelled = false;
    setLinkReachable({});
    void Promise.all(
      urls.map((url) =>
        fetch(url, { method: "HEAD", cache: "no-store" })
          .then((res) => ({ url, ok: res.ok }))
          .catch(() => ({ url, ok: false }))
      )
    ).then((results) => {
      if (cancelled) return;
      const next: Record<string, boolean> = {};
      for (const r of results) next[r.url] = r.ok;
      setLinkReachable(next);
    });
    return () => {
      cancelled = true;
    };
  }, [inspectorLinks]);

  const handleConfirmDelete = async () => {
    if (!deletingAsset) return;
    setIsDeleting(true);
    try {
      await onDeleteMovie(deletingAsset.id, deletingAsset.title);
      setDeletingAsset(null);
    } finally {
      setIsDeleting(false);
    }
  };

  const activeSpotlightAsset = library.find((a) => a.isSpotlight);

  return (
    <div className="space-y-5 font-sans">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <p className="font-sans text-caption-uppercase uppercase text-[#888888]">
            Titles
          </p>
          {activeSpotlightAsset ? (
            <div className="flex items-center gap-2 rounded-[8px] border border-amber-500/30 bg-amber-500/10 px-3 py-1 font-sans text-xs text-amber-300">
              <Sparkles className="h-3.5 w-3.5 fill-amber-400 text-amber-400 shrink-0" />
              <span>
                Hero: <strong className="font-medium text-white">{activeSpotlightAsset.title}</strong>
              </span>
              <button
                type="button"
                onClick={() => onSetSpotlight?.(null)}
                className="ml-1 text-[11px] text-amber-400/80 underline hover:text-amber-200"
              >
                Reset to Auto
              </button>
            </div>
          ) : (
            <span className="font-sans text-xs text-[#666666]">
              (Spotlight: Auto-Curated)
            </span>
          )}
        </div>
        <span className="tnum font-sans text-xs text-[#888888]">
          {library.length} {library.length === 1 ? "title" : "titles"} ready
        </span>
      </div>

      {isLoading ? (
        <SkeletonTable rows={6} label="Loading library" />
      ) : library.length === 0 ? (
        <div className="rounded-[14px] border border-[#222222] bg-[#181818] p-12 text-center font-sans text-sm text-[#888888]">
          No titles yet. Ingest a file in Admin to get started.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-[14px] border border-[#222222] bg-[#181818]">
          <table className="w-full min-w-[800px] text-left font-sans text-[13px]">
            <thead>
              <tr className="h-9 border-b border-[#222222] font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
                <th className="px-4 font-medium">Title</th>
                <th className="px-4 font-medium">Duration</th>
                <th className="px-4 font-medium">Quality</th>
                <th className="px-4 font-medium">A/V Sync</th>
                <th className="px-4 font-medium">Spotlight</th>
                <th className="px-4 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {library.map((asset) => {
                const artSrc =
                  asset.titleTreatmentSourceUrl ||
                  `/media/${asset.id}/title-treatment-source.webp` ||
                  asset.posterUrl;

                return (
                  <tr key={asset.id} className="border-b border-[#1A1A1A] transition-colors duration-150 ease-out last:border-0 hover:bg-[#222222]/40">
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-3">
                        <div className="relative flex h-16 w-11 aspect-[2/3] shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-[#262626] bg-[#0E0E0E] shadow-sm">
                          {artSrc ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={artSrc}
                              alt=""
                              className="h-full w-full object-cover"
                              onError={(e) => {
                                e.currentTarget.style.display = "none";
                                const fallback = e.currentTarget.nextElementSibling;
                                if (fallback) fallback.classList.remove("hidden");
                              }}
                            />
                          ) : null}
                          <div className={`flex h-full w-full items-center justify-center p-1 ${artSrc ? "hidden" : ""}`}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src="/hafflix-logo.png"
                              alt=""
                              draggable={false}
                              className="max-h-5 max-w-full object-contain opacity-75"
                            />
                          </div>
                        </div>
                        <div className="min-w-0">
                          <p className="truncate font-sans text-[13px] font-medium text-white" title={asset.title}>
                            {asset.title}
                          </p>
                          <p className="tnum font-sans text-[11px] text-[#888888] font-mono select-all">
                            <span className="font-sans font-medium text-[#666666]">Asset ID: </span>{asset.id}
                          </p>
                        </div>
                      </div>
                    </td>
                  <td className="tnum px-4 font-sans text-xs text-[#A8A8A8]">
                    {formatDuration(asset.durationSeconds)}
                  </td>
                  <td className="px-4">
                    <QualityBadges quality={asset.quality} />
                  </td>
                  <td className="px-4">
                    {(() => {
                      if (syncHealth === null) {
                        return (
                          <div
                            role="status"
                            aria-label="Checking A/V sync health"
                            className="inline-flex h-6 w-20 items-center justify-center rounded-[6px] border border-[#2A2A2A] bg-[#1E1E1E] animate-pulse"
                          >
                            <span className="h-2 w-12 rounded-[2px] bg-[#2E2E2E]" />
                          </div>
                        );
                      }
                      const health = syncHealth[asset.id];
                      if (!health || health.tracks.length < 2) {
                        return (
                          <span className="font-sans text-xs text-[#555555]">n/a</span>
                        );
                      }
                      const ok = health.passed;
                      // Zero tolerance: passed means spread <= 0.05s (one frame).
                      // No amber middle band — anything above fails loudly and
                      // blocks publish; the pipeline auto-heals or raises.
                      return (
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-[6px] border px-2.5 py-0.5 font-sans text-[11px] font-semibold ${
                            ok
                              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                              : "border-red-500/40 bg-red-500/10 text-red-300"
                          }`}
                        >
                          <span>{`±${health.spread_seconds.toFixed(2)}s`}</span>
                          <span className="font-normal opacity-70">{`${health.tracks.length} trk`}</span>
                        </span>
                      );
                    })()}
                  </td>
                  <td className="px-4">
                    {asset.isSpotlight ? (
                      <button
                        type="button"
                        onClick={() => onSetSpotlight?.(null)}
                        className="inline-flex items-center gap-1.5 rounded-[8px] border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 font-sans text-[11px] font-semibold text-amber-300 shadow-[0_0_12px_rgba(245,158,11,0.18)] transition-all duration-150 ease-out hover:bg-amber-500/25"
                      >
                        <Sparkles className="h-3 w-3 fill-amber-400 text-amber-400 shrink-0" />
                        <span>Spotlight Active</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onSetSpotlight?.(asset.id)}
                        className="inline-flex items-center gap-1.5 rounded-[8px] border border-[#333333] bg-transparent px-2.5 py-1 font-sans text-[11px] font-medium text-[#777777] transition-all duration-150 ease-out hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300"
                      >
                        <Sparkles className="h-3 w-3 text-current shrink-0" />
                        <span>Feature</span>
                      </button>
                    )}
                  </td>
                  <td className="px-4">
                    <div className="flex items-center justify-end gap-2">
                      <Link
                        href={`/watch/${asset.id}`}
                        className="sr-focusable flex h-8 items-center gap-1 rounded-[8px] bg-white px-3 font-sans text-xs font-semibold text-black transition-colors duration-150 ease-out hover:bg-[#E8E8E8]"
                      >
                        <Play className="h-3 w-3 fill-black" />
                        <span>Play</span>
                      </Link>
                      <button
                        type="button"
                        onClick={() => setInspectingAsset(asset)}
                        className="sr-focusable flex h-8 items-center gap-1 rounded-[8px] border border-[#333333] bg-[#222222] px-2.5 font-sans text-xs font-medium text-[#A8A8A8] transition-colors duration-150 ease-out hover:text-white"
                      >
                        <Info className="h-3 w-3" />
                        <span>Streams</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingAsset(asset)}
                        aria-label={`Delete ${asset.title}`}
                        className="sr-focusable rounded-[8px] p-2 text-[#A8A8A8] transition-colors duration-150 ease-out hover:bg-[#FF4D4D]/10 hover:text-[#FF5C5C]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            </tbody>
          </table>
        </div>
      )}

      {inspectingAsset && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 font-sans">
          <div className="w-full max-w-[640px] rounded-[16px] border border-[#333333] bg-[#181818] p-6">
            <div className="flex items-center justify-between border-b border-[#222222] pb-3">
              <div>
                <h3 className="font-sans text-[15px] font-semibold text-white">Streams</h3>
                <p className="tnum font-sans text-xs text-[#888888]">{inspectingAsset.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setInspectingAsset(null)}
                aria-label="Close"
                className="sr-focusable rounded-[8px] p-1 text-[#888888] transition-colors duration-150 ease-out hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-2">
              {inspectorLinks.map((item) => {
                const reachable = linkReachable[item.url];
                return (
                <div key={item.label} className="rounded-[10px] border border-[#222222] bg-[#000000] p-3">
                  <div className="mb-1 flex items-center justify-between font-sans text-[11px] text-[#A8A8A8]">
                    <span className="flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        title={reachable === undefined ? "Checking" : reachable ? "Available" : "Not generated for this title"}
                        className={`inline-block h-1.5 w-1.5 rounded-full ${
                          reachable === undefined
                            ? "bg-[#888888]"
                            : reachable
                              ? "bg-[#33D17A]"
                              : "bg-[#333333]"
                        }`}
                      />
                      {item.label}
                      {reachable === false && (
                        <span className="text-[#666666]">(not generated)</span>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText(item.url)}
                      className="sr-focusable flex items-center gap-1 transition-colors duration-150 ease-out hover:text-white"
                    >
                      {copiedUrl === item.url ? (
                        <Check className="h-3 w-3 text-[#33D17A]" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>{copiedUrl === item.url ? "Copied" : "Copy"}</span>
                    </button>
                  </div>
                  <div className="terminal break-all text-xs text-white">{item.url}</div>
                </div>
                );
              })}
            </div>

            <div className="mt-6 flex justify-end">
              <button
                type="button"
                onClick={() => setInspectingAsset(null)}
                className="sr-focusable h-10 rounded-[8px] border border-[#333333] bg-[#222222] px-4 font-sans text-[13px] font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A]"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmationModal
        isOpen={deletingAsset != null}
        title={deletingAsset ? `Delete "${deletingAsset.title}"?` : "Delete title?"}
        description="This removes all files and records. This can’t be undone."
        confirmLabel="Delete"
        isLoading={isDeleting}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeletingAsset(null)}
      />
    </div>
  );
};
