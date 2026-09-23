"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { Film, Upload, Check, AlertCircle, Sparkles, Image as ImageIcon, Link2, RefreshCw, X, Clapperboard } from "lucide-react";
import { TitleTreatmentStudio } from "./TitleTreatmentStudio";
import { TmdbCurrentPanel } from "./TmdbCurrentPanel";
import { TmdbWizard } from "./TmdbWizard";
import { formatDuration } from "@/lib/formatters";

interface AssetItem {
  id: string;
  title: string;
  state: string;
  durationSeconds: number | null;
  posterUrl: string | null;
  releaseYear: number | null;
  synopsis: string | null;
  quality?: {
    resolution?: string;
    dolbyVision?: boolean;
    hdr?: string;
    audioLabel?: string;
  };
}

export function MetadataManager() {
  const [assets, setAssets] = useState<AssetItem[]>([]);
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Form State
  const [formTitle, setFormTitle] = useState("");
  const [formYear, setFormYear] = useState<string>("");
  const [formSynopsis, setFormSynopsis] = useState("");
  const [formPosterUrl, setFormPosterUrl] = useState("");
  const [previewImage, setPreviewImage] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const prevAssetIdRef = useRef<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [tmdbOpen, setTmdbOpen] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [, setTmdbCurrent] = useState<unknown>(null);

  // Show status feedback with auto-dismiss
  const showFeedback = useCallback((type: "success" | "error", text: string) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setStatusMessage({ type, text });
    toastTimerRef.current = setTimeout(() => {
      setStatusMessage(null);
    }, 4500);
  }, []);

  // Clean up timer on unmount
  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Load assets from /api/v3/assets
  const loadAssets = useCallback(async () => {
    try {
      const res = await fetch("/api/v3/assets");
      if (!res.ok) throw new Error("Failed to load assets");
      const data = (await res.json()) as AssetItem[];
      setAssets(data);
      if (data.length > 0 && !selectedAssetId) {
        setSelectedAssetId(data[0].id);
      }
    } catch {
      showFeedback("error", "Unable to load titles from engine.");
    } finally {
      setIsLoading(false);
    }
  }, [selectedAssetId, showFeedback]);

  useEffect(() => {
    void loadAssets();
  }, [loadAssets]);

  // Selected asset
  const selectedAsset = assets.find((a) => a.id === selectedAssetId) || null;

  // Sync form state when selecting a DIFFERENT asset ID, or when an
  // import refresh lands (refreshTick) — otherwise the form keeps showing
  // pre-import values after TMDB writes new ones.
  const lastSyncTickRef = useRef<number>(-1);
  useEffect(() => {
    if (selectedAsset) {
      if (
        selectedAsset.id !== prevAssetIdRef.current ||
        refreshTick !== lastSyncTickRef.current
      ) {
        prevAssetIdRef.current = selectedAsset.id;
        lastSyncTickRef.current = refreshTick;
        setFormTitle(selectedAsset.title || "");
        setFormYear(selectedAsset.releaseYear ? String(selectedAsset.releaseYear) : "");
        setFormSynopsis(selectedAsset.synopsis || "");
        setFormPosterUrl(selectedAsset.posterUrl || "");
        setPreviewImage(selectedAsset.posterUrl || null);
        setStatusMessage(null);
      } else {
        // If the same asset was refreshed in the background, sync poster URL if not actively set
        if (selectedAsset.posterUrl && !previewImage) {
          setPreviewImage(selectedAsset.posterUrl);
        }
      }
    }
  }, [selectedAsset, previewImage, refreshTick]);

  // Handle Cover Image Upload
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedAsset) return;

    // Instant local preview
    const objectUrl = URL.createObjectURL(file);
    setPreviewImage(objectUrl);

    setIsUploading(true);

    try {
      const formData = new FormData();
      formData.append("file", file);

      const res = await fetch(`/api/v3/assets/${selectedAsset.id}/poster`, {
        method: "POST",
        body: formData,
      });

      if (!res.ok) {
        throw new Error(`Upload failed (${res.status})`);
      }

      const data = await res.json();
      setFormPosterUrl(data.posterUrl);
      setPreviewImage(data.posterUrl);
      showFeedback("success", "Cover image uploaded and saved directly to movie folder.");
      void loadAssets();
    } catch (err: unknown) {
      showFeedback("error", err instanceof Error ? err.message : "Failed to upload cover image.");
      // Revert preview on error
      setPreviewImage(selectedAsset.posterUrl);
    } finally {
      setIsUploading(false);
    }
  };

  // Save Metadata
  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAsset) return;

    setIsSaving(true);

    try {
      const parsedYear = formYear.trim() ? parseInt(formYear.trim(), 10) : null;
      const res = await fetch(`/api/v3/assets/${selectedAsset.id}/metadata`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: formTitle.trim() || selectedAsset.title,
          releaseYear: isNaN(Number(parsedYear)) ? null : parsedYear,
          synopsis: formSynopsis.trim() || null,
          posterUrl: formPosterUrl.trim() || null,
        }),
      });

      if (!res.ok) {
        throw new Error(`Save failed (${res.status})`);
      }

      setJustSaved(true);
      setTimeout(() => setJustSaved(false), 3000);
      showFeedback("success", "Theatrical metadata and artwork saved successfully.");
      void loadAssets();
    } catch (err: unknown) {
      showFeedback("error", err instanceof Error ? err.message : "Failed to save metadata.");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-architectural-subtle pb-4">
        <div>
          <h2 className="text-xl font-semibold text-white tracking-tight">Studio Metadata & Artwork Console</h2>
          <p className="text-xs text-text-secondary mt-1">
            Manage high-resolution cover artwork, theatrical titles, release years, and narrative overviews.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadAssets()}
            className="flex items-center gap-1.5 self-start rounded border border-architectural-subtle bg-surface px-3 py-1.5 text-xs text-text-secondary hover:text-white hover:border-architectural-hover transition-colors"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh Titles</span>
          </button>
          <button
            type="button"
            disabled={!selectedAsset}
            onClick={() => setTmdbOpen(true)}
            className="flex items-center gap-1.5 self-start rounded border border-[#E50914]/40 bg-[#E50914]/[.07] px-3 py-1.5 text-xs font-medium text-[#E50914] transition hover:border-[#E50914]/70 disabled:opacity-50"
          >
            <Clapperboard className="h-3.5 w-3.5" />
            <span>Import from TMDB</span>
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="flex min-h-[300px] items-center justify-center font-mono text-xs text-text-tertiary">
          Loading catalog assets…
        </div>
      ) : assets.length === 0 ? (
        <div className="rounded-xl border border-architectural-subtle bg-surface/40 p-12 text-center text-text-secondary">
          No assets registered yet. Ingest a master file in the Ingest tab to begin.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left Column: Asset Picker & Live Floating Card Preview (5 Cols) */}
          <div className="lg:col-span-5 space-y-6">
            {/* Title Selector */}
            <div className="space-y-2">
              <label className="font-mono text-xs text-text-secondary uppercase tracking-wider block">
                Select Film to Edit ({assets.length})
              </label>
              <select
                value={selectedAssetId || ""}
                onChange={(e) => setSelectedAssetId(e.target.value)}
                className="w-full rounded border border-architectural-subtle bg-surface px-3 py-2 text-xs text-white outline-none focus:border-white/40 cursor-pointer"
              >
                {assets.map((a) => (
                  <option key={a.id} value={a.id} className="bg-obsidian text-white">
                    {a.title} ({a.state})
                  </option>
                ))}
              </select>
            </div>

            {/* Live Floating Card Preview Box */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] uppercase tracking-wider text-text-tertiary">
                  Live Floating Card Preview
                </span>
                <span className="font-mono text-[10px] text-status-active-light">
                  Borderless · Dynamic Shadow
                </span>
              </div>

              {/* Cover preview — 16:9 rectangle matching the library card */}
              <div className="flex justify-center p-6 rounded-2xl bg-[#08090A]">
                <div
                  className="relative aspect-video w-full max-w-xl overflow-hidden rounded-xl bg-[#0F1116] shadow-[inset_0_0_0_1.5px_#0F1116,0_16px_36px_-8px_rgba(0,0,0,0.85),0_6px_20px_-4px_rgba(0,0,0,0.65)] transition-all duration-100 ease-out hover:-translate-y-1.5 hover:shadow-[inset_0_0_0_1.5px_#0F1116,0_28px_56px_-12px_rgba(0,0,0,0.98),0_14px_28px_-6px_rgba(0,0,0,0.8)] isolate [transform:translateZ(0)]"
                  style={{ WebkitMaskImage: "-webkit-radial-gradient(white, black)" }}
                >
                  {/* Poster Art */}
                  {previewImage ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={previewImage}
                      alt={formTitle || "Poster Preview"}
                      className="h-full w-full object-cover object-center"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center text-zinc-600 gap-2">
                      <Film className="h-12 w-12 opacity-40" />
                      <span className="font-mono text-[11px] text-zinc-500">No Cover Art</span>
                    </div>
                  )}

                  {/* Top Badges */}
                  <div className="absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between z-10">
                    <div className="flex items-center gap-1">
                      <span className="rounded bg-black/80 px-2 py-0.5 font-mono text-[9px] font-bold text-red-400 shadow-md">
                        DV
                      </span>
                      <span className="rounded bg-black/80 px-2 py-0.5 font-mono text-[9px] font-semibold text-zinc-300 shadow-md">
                        4K
                      </span>
                    </div>
                  </div>

                  {/* Bottom Scrim & Typography */}
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[65%] bg-gradient-to-t from-[#0F1116] via-[#0F1116]/85 via-35% to-transparent" />
                  <div className="absolute inset-x-0 bottom-0 p-4 z-10 space-y-1">
                    <h3 className="truncate text-base font-semibold text-white leading-tight">
                      {formTitle || selectedAsset?.title || "Untitled Film"}
                    </h3>
                    <div className="flex items-center gap-2 font-mono text-[11px] text-zinc-400 tabular-nums">
                      <span>{formYear || "2026"}</span>
                      {selectedAsset?.durationSeconds && (
                        <span>• {formatDuration(selectedAsset.durationSeconds)}</span>
                      )}
                      <span>• 5.1</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Folder Containment Architecture Notice */}
            <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-3 text-[11px] text-zinc-400 space-y-1 leading-relaxed">
              <div className="font-mono text-white text-[11px] font-semibold flex items-center gap-1.5">
                <Check className="h-3.5 w-3.5 text-status-completed" />
                Asset Folder Containment
              </div>
              <p>
                All uploaded artwork is written strictly to{" "}
                <code className="rounded bg-white/[0.06] px-1 py-0.2 font-mono text-zinc-300">
                  cinema/library/assets/{selectedAsset?.id || "{id}"}/
                </code>
                . Deleting this movie will clean up 100% of these files automatically.
              </p>
            </div>
          </div>

          {/* Right Column: Upload & Metadata Editing Form (7 Cols) */}
          <div className="lg:col-span-7 space-y-6">
            {/* Status Alert Banner (with smooth 4.5s persistence and dismiss button) */}
            {statusMessage && (
              <div
                className={`flex items-center justify-between rounded-lg border p-3.5 text-xs shadow-md transition-all duration-100 ${
                  statusMessage.type === "success"
                    ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-300"
                    : "border-red-500/40 bg-red-950/40 text-red-300"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  {statusMessage.type === "success" ? (
                    <Check className="h-4 w-4 shrink-0 text-emerald-400" />
                  ) : (
                    <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
                  )}
                  <span className="font-medium">{statusMessage.text}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setStatusMessage(null)}
                  className="rounded p-1 text-zinc-400 hover:text-white transition-colors"
                  aria-label="Dismiss message"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* Cover Image Upload Card */}
            <div className="rounded-xl border border-architectural-subtle bg-surface p-5 sm:p-6 space-y-4">
              <div className="flex items-center gap-2 border-b border-architectural-subtle pb-3">
                <ImageIcon className="h-4 w-4 text-text-tertiary" />
                <h3 className="font-semibold text-sm text-white">Cover Image Upload</h3>
              </div>

              {/* Upload Drop Zone */}
              <div
                onClick={() => fileInputRef.current?.click()}
                className="group flex flex-col items-center justify-center rounded-lg border border-dashed border-architectural-subtle bg-obsidian/60 p-6 text-center cursor-pointer transition-colors hover:border-white/40 hover:bg-obsidian/80"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/webp,image/jpeg,image/png"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-white/[0.04] text-text-tertiary group-hover:text-white transition-colors">
                  <Upload className="h-5 w-5" />
                </div>
                <p className="mt-2 text-xs font-medium text-white">
                  Click to browse or drop high-res cover image
                </p>
                <p className="mt-1 font-mono text-[10px] text-text-tertiary">
                  Recommended: 16:9 landscape cover · WebP, JPEG, PNG
                </p>
                {isUploading && (
                  <p className="mt-2 font-mono text-xs text-status-active-light animate-pulse">
                    Uploading image into asset container…
                  </p>
                )}
              </div>

              {/* URL Alternative */}
              <div className="space-y-1.5 pt-2">
                <label className="flex items-center gap-1.5 font-mono text-[11px] text-text-secondary">
                  <Link2 className="h-3 w-3" />
                  <span>Or Set Artwork Path / URL</span>
                </label>
                <input
                  type="text"
                  value={formPosterUrl}
                  onChange={(e) => {
                    setFormPosterUrl(e.target.value);
                    setPreviewImage(e.target.value || null);
                  }}
                  placeholder="/media/.../thumbnails/poster.webp or https://..."
                  className="w-full rounded border border-architectural-subtle bg-obsidian px-3 py-2 font-mono text-xs text-white placeholder-text-tertiary outline-none focus:border-white/40"
                />
              </div>
            </div>

            {/* Title Treatment Overlay Studio */}
            {selectedAsset && (
              <TitleTreatmentStudio
                assetId={selectedAsset.id}
                assetTitle={selectedAsset.title}
                posterUrl={previewImage}
                onSaved={() => undefined}
              />
            )}

            {/* Core Metadata Form */}
            <form onSubmit={handleSave} className="rounded-xl border border-architectural-subtle bg-surface p-5 sm:p-6 space-y-4">
              <div className="flex items-center gap-2 border-b border-architectural-subtle pb-3">
                <Sparkles className="h-4 w-4 text-text-tertiary" />
                <h3 className="font-semibold text-sm text-white">Theatrical Details</h3>
              </div>

              {/* Title & Year */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="sm:col-span-2 space-y-1.5">
                  <label className="font-mono text-xs text-text-secondary">Film Title</label>
                  <input
                    type="text"
                    value={formTitle}
                    onChange={(e) => setFormTitle(e.target.value)}
                    required
                    placeholder="e.g. Tony"
                    className="w-full rounded border border-architectural-subtle bg-obsidian px-3 py-2 text-xs text-white placeholder-text-tertiary outline-none focus:border-white/40"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="font-mono text-xs text-text-secondary">Release Year</label>
                  <input
                    type="number"
                    value={formYear}
                    onChange={(e) => setFormYear(e.target.value)}
                    placeholder="2026"
                    min="1900"
                    max="2100"
                    className="w-full rounded border border-architectural-subtle bg-obsidian px-3 py-2 font-mono text-xs text-white placeholder-text-tertiary outline-none focus:border-white/40"
                  />
                </div>
              </div>

              {/* Synopsis / Overview */}
              <div className="space-y-1.5">
                <label className="font-mono text-xs text-text-secondary">Narrative Synopsis / Overview</label>
                <textarea
                  rows={4}
                  value={formSynopsis}
                  onChange={(e) => setFormSynopsis(e.target.value)}
                  placeholder="Mastered in original theatrical scope and reference high dynamic range..."
                  className="w-full rounded border border-architectural-subtle bg-obsidian p-3 text-xs leading-relaxed text-white placeholder-text-tertiary outline-none focus:border-white/40"
                />
              </div>

              {/* Submit Row with visual checkmark state */}
              <div className="flex items-center justify-end gap-3 pt-3 border-t border-architectural-subtle">
                <button
                  type="submit"
                  disabled={isSaving}
                  className={`flex items-center gap-2 rounded px-6 py-2.5 text-xs font-semibold transition-all duration-100 outline-none ${
                    justSaved
                      ? "bg-emerald-500 text-black shadow-lg"
                      : "bg-white text-black hover:bg-zinc-200"
                  } disabled:opacity-50`}
                >
                  {isSaving ? (
                    <>
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      <span>Saving Changes…</span>
                    </>
                  ) : justSaved ? (
                    <>
                      <Check className="h-4 w-4 stroke-[3]" />
                      <span>Changes Saved</span>
                    </>
                  ) : (
                    <span>Save Changes</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {selectedAsset && (
        <TmdbCurrentPanel assetId={selectedAsset.id} refreshTick={refreshTick} onLoaded={setTmdbCurrent} />
      )}
      {selectedAsset && (
        <TmdbWizard
          assetId={selectedAsset.id}
          assetTitle={formTitle.trim() || selectedAsset.title}
          assetYear={formYear.trim() ? Number(formYear.trim()) || null : selectedAsset.releaseYear}
          isOpen={tmdbOpen}
          onClose={() => setTmdbOpen(false)}
          onImported={() => {
            void loadAssets().finally(() => setRefreshTick((tick) => tick + 1));
          }}
        />
      )}
    </div>
  );
}
