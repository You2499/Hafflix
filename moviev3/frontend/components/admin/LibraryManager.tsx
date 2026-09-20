"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Check, Copy, Film, Info, Play, Trash2, X } from "lucide-react";
import { QualityBadges } from "../library/QualityBadges";
import type { LibraryAsset } from "@/types/v3";
import { formatDuration } from "@/lib/formatters";

interface LibraryManagerProps {
  library: LibraryAsset[];
  onDeleteMovie: (assetId: string, title: string) => Promise<void>;
}

export const LibraryManager: React.FC<LibraryManagerProps> = ({
  library,
  onDeleteMovie,
}) => {
  const [inspectingAsset, setInspectingAsset] = useState<LibraryAsset | null>(null);
  const [deletingAsset, setDeletingAsset] = useState<LibraryAsset | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  // Live reachability per inspector URL (HEAD against /media, same origin).
  // Family manifests only exist when the title was published with that
  // family (e.g. no Dolby Vision rows on an SDR title), so missing links
  // are shown as "not generated", not errors.
  const [linkReachable, setLinkReachable] = useState<Record<string, boolean>>({});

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
            { label: "Master RFC 8216 Manifest", url: inspectingAsset.masterManifestUrl },
            { label: "H.264 SDR Stream", url: `/media/${inspectingAsset.id}/master-h264-sdr.m3u8` },
            { label: "HEVC SDR Stream", url: `/media/${inspectingAsset.id}/master-hevc-sdr.m3u8` },
            { label: "HEVC HDR10 Stream", url: `/media/${inspectingAsset.id}/master-hevc-hdr10.m3u8` },
            { label: "Dolby Vision P8 Stream", url: `/media/${inspectingAsset.id}/master-dolby-vision-p8.m3u8` },
            { label: "Dolby Vision P5 Stream", url: `/media/${inspectingAsset.id}/master-dolby-vision-p5.m3u8` },
            { label: "Trickplay I-Frame Playlist", url: `/media/${inspectingAsset.id}/trickplay/iframe.m3u8` },
            { label: "Scrubber Storyboard", url: `/media/${inspectingAsset.id}/thumbnails/thumbs.vtt` },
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

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="font-semibold text-lg text-white">Published Movies Library</h3>
          <p className="text-xs text-cinema-muted">
            Inspect RFC 8216 master manifests, Dolby Vision streams, and manage permanent storage.
          </p>
        </div>
        <span className="font-mono text-xs text-cinema-muted">
          {library.length} {library.length === 1 ? "title" : "titles"} ready
        </span>
      </div>

      {library.length === 0 ? (
        <div className="rounded-xl border border-cinema-border bg-cinema-surface/40 p-12 text-center text-cinema-muted">
          No published movies in the library yet. Queue an ingest in the Ingest tab to begin.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
          {library.map((asset) => (
            <div
              key={asset.id}
              className="flex flex-col justify-between overflow-hidden rounded-xl bg-[#111317] shadow-[0_10px_28px_-8px_rgba(0,0,0,0.85),0_4px_12px_-4px_rgba(0,0,0,0.6)] hover:shadow-[0_20px_40px_-10px_rgba(0,0,0,0.95)] hover:-translate-y-1 transition-all duration-100 group"
            >
              {/* Poster / Header Area */}
              <div className="relative aspect-video w-full bg-cinema-black overflow-hidden flex items-center justify-center">
                {asset.posterUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={asset.posterUrl}
                    alt={asset.title}
                    className="h-full w-full object-cover transition-opacity duration-150"
                  />
                ) : (
                  <Film className="h-8 w-8 text-text-tertiary transition-colors" />
                )}
                <div className="absolute top-2 right-2 rounded bg-black/80 px-2 py-0.5 font-mono text-[10px] text-white tabular-nums shadow-md">
                  {formatDuration(asset.durationSeconds)}
                </div>
              </div>

              {/* Title & Quality Badges */}
              <div className="p-4 flex-1 flex flex-col justify-between">
                <div>
                  <h4 className="font-semibold text-sm text-white truncate" title={asset.title}>
                    {asset.title}
                  </h4>
                  <div className="mt-2">
                    <QualityBadges quality={asset.quality} />
                  </div>
                </div>

                {/* Actions */}
                <div className="mt-4 flex items-center justify-between gap-2 border-t border-cinema-border/60 pt-3">
                  <div className="flex items-center gap-1.5">
                    <Link
                      href={`/watch/${asset.id}`}
                      className="flex items-center gap-1 rounded bg-white px-3 py-1 text-xs font-semibold text-cinema-black hover:bg-zinc-200 transition"
                    >
                      <Play className="h-3 w-3 fill-cinema-black" />
                      <span>Play</span>
                    </Link>

                    <button
                      type="button"
                      onClick={() => setInspectingAsset(asset)}
                      className="flex items-center gap-1 rounded border border-cinema-border bg-cinema-black px-2.5 py-1 text-xs font-medium text-cinema-muted hover:text-white transition"
                      title="Inspect Stream Manifests & URLs"
                    >
                      <Info className="h-3 w-3" />
                      <span>Streams</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setDeletingAsset(asset)}
                    className="rounded p-1 text-cinema-muted hover:text-status-error hover:bg-status-error/10 transition"
                    title="Delete Movie"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* STREAM INSPECTOR MODAL */}
      {inspectingAsset && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="w-full max-w-2xl rounded-xl border border-cinema-border bg-cinema-surface p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-cinema-border pb-3">
              <div>
                <h3 className="font-semibold text-lg text-white">Stream Inspector</h3>
                <p className="font-mono text-xs text-cinema-muted">{inspectingAsset.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setInspectingAsset(null)}
                className="rounded p-1 text-cinema-muted hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-3 font-mono text-xs">
              {inspectorLinks.map((item) => {
                const reachable = linkReachable[item.url];
                return (
                <div key={item.label} className="rounded-lg border border-cinema-border bg-cinema-black p-3">
                  <div className="flex items-center justify-between text-cinema-muted text-[11px] mb-1">
                    <span className="flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        title={reachable === undefined ? "Checking…" : reachable ? "Available" : "Not generated for this title"}
                        className={`inline-block h-1.5 w-1.5 rounded-full ${
                          reachable === undefined
                            ? "bg-cinema-muted animate-pulse"
                            : reachable
                              ? "bg-status-success"
                              : "bg-cinema-muted/40"
                        }`}
                      />
                      {item.label}
                      {reachable === false && (
                        <span className="text-cinema-muted/70">(not generated for this title)</span>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText(item.url)}
                      className="flex items-center gap-1 hover:text-white transition"
                    >
                      {copiedUrl === item.url ? (
                        <Check className="h-3 w-3 text-status-success" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>{copiedUrl === item.url ? "Copied" : "Copy URL"}</span>
                    </button>
                  </div>
                  <div className="text-white break-all text-xs select-all">{item.url}</div>
                </div>
                );
              })}
            </div>

            <div className="mt-6 flex justify-end">
              <button
                type="button"
                onClick={() => setInspectingAsset(null)}
                className="rounded-lg bg-cinema-black border border-cinema-border px-4 py-2 text-xs font-semibold text-white hover:bg-cinema-elevated"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CONFIRM DELETE MODAL */}
      {deletingAsset && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-xl border border-status-error/40 bg-cinema-surface p-6 shadow-2xl">
            <h3 className="font-semibold text-lg text-white">Permanently Delete Movie?</h3>
            <p className="mt-2 text-sm text-cinema-muted leading-relaxed">
              Are you sure you want to permanently delete <strong className="text-white">"{deletingAsset.title}"</strong>?
              This will remove all multi-rendition 4K fMP4 segments, audio stems, thumbnails, and database records from disk.
            </p>
            <p className="mt-2 font-mono text-xs text-status-error">
              This action is permanent and cannot be undone.
            </p>

            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setDeletingAsset(null)}
                className="rounded-lg border border-cinema-border bg-cinema-black px-4 py-2 text-xs font-medium text-cinema-muted hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => void handleConfirmDelete()}
                className="rounded-lg bg-status-error px-4 py-2 text-xs font-semibold text-white hover:bg-red-600 transition disabled:opacity-50"
              >
                {isDeleting ? "Deleting Files…" : "Permanently Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
