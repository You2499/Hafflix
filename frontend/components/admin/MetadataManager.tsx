"use client";

import React, { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { Film, Upload, Check, AlertCircle, Sparkles, Image as ImageIcon, Link2, RefreshCw, X, Clapperboard } from "lucide-react";
import { TitleTreatmentStudio } from "./TitleTreatmentStudio";
import { TmdbCurrentPanel } from "./TmdbCurrentPanel";
import { TmdbWizard } from "./TmdbWizard";
import { Dropdown } from "@/components/primitives/Dropdown";
import { formatDuration } from "@/lib/formatters";
import { treatmentOverlayStyle, type TreatmentPlacement } from "@/lib/treatment";

interface AssetItem {
  id: string;
  title: string;
  state: string;
  durationSeconds: number | null;
  posterUrl: string | null;
  releaseYear: number | null;
  synopsis: string | null;
  quality?: {
    resolution?: string | null;
    dolbyVision?: boolean | null;
    dolby_vision?: boolean | null;
    hdr?: string | null;
    audioLabel?: string | null;
    audio_label?: string | null;
    audioChannels?: number | null;
    audio_channels?: number | null;
    primary_width?: number | null;
    primary_height?: number | null;
    tier_key?: string | null;
    fps?: number | null;
    languages?: string[];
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

  // Title Treatment state for live preview overlay
  const [treatment, setTreatment] = useState<{
    url: string | null;
    display?: TreatmentPlacement | null;
  } | null>(null);

  const loadTreatment = useCallback(async (assetId: string) => {
    try {
      const res = await fetch(`/api/v3/assets/${assetId}/title-treatment`, { cache: "no-store" });
      if (!res.ok) {
        setTreatment(null);
        return;
      }
      const data = (await res.json()) as {
        url: string | null;
        params?: { display?: TreatmentPlacement | null } | null;
      };
      if (data?.url) {
        setTreatment({
          url: data.url,
          display: data.params?.display ?? null,
        });
      } else {
        setTreatment(null);
      }
    } catch {
      setTreatment(null);
    }
  }, []);

  useEffect(() => {
    if (selectedAssetId) {
      void loadTreatment(selectedAssetId);
    } else {
      setTreatment(null);
    }
  }, [selectedAssetId, loadTreatment, refreshTick]);

  // Dynamic card quality badges derived authentically from asset specs
  const cardBadges = useMemo(() => {
    if (!selectedAsset) return [];
    const q = selectedAsset.quality;
    const badges: string[] = [];
    if (!q) return badges;

    // Resolution
    const width = q.primary_width ?? 0;
    const height = q.primary_height ?? 0;
    const res = (q.resolution || "").toLowerCase();

    if (res.includes("2160") || res.includes("4k") || width >= 3840) {
      badges.push("4K");
    } else if (res.includes("1080") || height >= 1080) {
      badges.push("1080p");
    } else if (res.includes("720") || height >= 720) {
      badges.push("720p");
    }

    // HDR / Dolby Vision
    if (q.dolbyVision || q.dolby_vision) {
      badges.push("DV");
    } else if (q.hdr && q.hdr.toUpperCase().includes("HDR")) {
      badges.push(q.hdr.toUpperCase());
    }

    // Audio Channels
    const channels = q.audioChannels ?? q.audio_channels;
    if (channels === 6) {
      badges.push("5.1");
    } else if (channels === 8) {
      badges.push("7.1");
    } else if (channels === 2) {
      badges.push("STEREO");
    }

    return badges;
  }, [selectedAsset]);

  // Handle Cover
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
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-sans text-[15px] font-semibold text-white">Metadata</h2>
          <p className="text-xs text-text-secondary mt-1">
            Edit titles, art, and descriptions.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadAssets()}
            className="sr-focusable flex h-9 items-center gap-1.5 self-start rounded-md border border-[#333333] bg-[#222222] px-3 font-sans text-[13px] font-medium text-[#A8A8A8] transition-colors duration-150 ease-out hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            disabled={!selectedAsset}
            onClick={() => setTmdbOpen(true)}
            className="sr-focusable flex h-9 items-center gap-1.5 self-start rounded-md border border-[#333333] bg-[#222222] px-3 font-sans text-[13px] font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A] disabled:opacity-40"
          >
            <Clapperboard className="h-3.5 w-3.5" />
            <span>Import from TMDB</span>
          </button>
        </div>
      </div>

      {isLoading ? (
        <div role="status" aria-busy="true" aria-label="Loading metadata">
          <p className="sr-only">Loading…</p>
          <div aria-hidden="true" className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-5">
              <div className="h-10 rounded-md bg-[#222222]" />
              <div className="aspect-video rounded-xl border border-[#222222] bg-[#181818]" />
            </div>
            <div className="space-y-4 lg:col-span-7">
              <div className="h-[120px] rounded-xl border border-[#222222] bg-[#181818]" />
              <div className="h-[220px] rounded-xl border border-[#222222] bg-[#181818]" />
            </div>
          </div>
        </div>
      ) : assets.length === 0 ? (
        <div className="rounded-xl border border-[#222222] bg-[#181818] p-12 text-center font-sans text-sm text-[#888888]">
          No titles yet. Ingest a file in Admin to get started.
        </div>
      ) : (
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
          {/* Left Column: Asset Picker & Preview (5 Cols) */}
          <div className="space-y-4 lg:col-span-5">
            {/* Title Selector */}
            <div className="space-y-2">
              <label className="block font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
                Title ({assets.length})
              </label>
              <Dropdown
                value={selectedAssetId || ""}
                onChange={(next) => setSelectedAssetId(next)}
                ariaLabel="Title"
                placeholder="No titles."
                options={assets.map((a) => ({ value: a.id, label: a.title, hint: a.state }))}
              />
            </div>

            {/* Live Cinema Card Preview Box */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="font-sans tnum text-[11px] uppercase tracking-[0.08em] text-[#888888]">
                    Card Preview
                  </span>
                  <span className="rounded bg-[#1A1A1A] px-1.5 py-0.5 font-sans text-[10px] text-[#A8A8A8]">
                    16:9 Cinema
                  </span>
                </div>
                <span className="font-sans text-[11px] text-[#777777]">
                  {treatment?.url ? "✓ Title Logo Active" : "Standard Typography"}
                </span>
              </div>

              {/* Cover preview — 16:9 Cinema Card matching screenroom catalog */}
              <div className="flex justify-center rounded-xl bg-[#0C0C0C] p-3.5 border border-[#1F1F1F]">
                <div className="relative aspect-video w-full max-w-xl overflow-hidden rounded-[16px] bg-[#141414] shadow-2xl ring-1 ring-inset ring-white/[0.06]">
                  {/* Poster Art */}
                  {previewImage ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={previewImage}
                      alt={formTitle || "Poster Preview"}
                      className="h-full w-full object-cover object-center"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center text-[#555555] gap-2">
                      <Film className="h-8 w-8 opacity-40" />
                      <span className="font-sans tnum text-[11px] text-[#777777]">No Cover Art</span>
                    </div>
                  )}

                  {/* Dynamic Top Badges & Status */}
                  <div className="absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between z-10 pointer-events-none">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {cardBadges.map((badge) => (
                        <span
                          key={badge}
                          className="rounded bg-black/75 backdrop-blur-md px-1.5 py-0.5 font-sans tnum text-[9px] font-bold tracking-wider text-white border border-white/10 shadow-sm"
                        >
                          {badge}
                        </span>
                      ))}
                    </div>
                    {selectedAsset?.state && (
                      <span
                        className={`rounded px-1.5 py-0.5 font-sans text-[9px] font-semibold tracking-wider uppercase backdrop-blur-md ${
                          selectedAsset.state === "READY"
                            ? "bg-[#33D17A]/15 text-[#33D17A] border border-[#33D17A]/30"
                            : selectedAsset.state === "PROCESSING"
                              ? "bg-[#06B6D4]/15 text-[#06B6D4] border border-[#06B6D4]/30"
                              : "bg-black/60 text-[#888888] border border-white/10"
                        }`}
                      >
                        {selectedAsset.state}
                      </span>
                    )}
                  </div>

                  {/* Scrim strictly restricted to bottom 48% so artwork stays crisp and bright */}
                  {previewImage && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-0 bottom-0 h-[48%] bg-gradient-to-t from-black/95 via-black/40 to-transparent"
                    />
                  )}

                  {/* Title Treatment Overlay (with scale/position) or Typographic Fallback */}
                  {treatment?.url ? (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute z-10 origin-bottom"
                      style={treatmentOverlayStyle(treatment.display, { y: 6, w: 76 })}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={treatment.url}
                        alt=""
                        draggable={false}
                        className="w-full max-h-[48px] sm:max-h-[54px] object-contain object-bottom-left drop-shadow-[0_4px_16px_rgba(0,0,0,0.9)]"
                      />
                    </div>
                  ) : (
                    <div className="pointer-events-none absolute bottom-3.5 left-3.5 sm:bottom-4 sm:left-4 z-10 max-w-[85%] drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
                      <h3 className="line-clamp-2 font-sans text-sm sm:text-base font-semibold leading-tight text-white">
                        {formTitle || selectedAsset?.title || "Untitled"}
                      </h3>
                    </div>
                  )}
                </div>
              </div>

              {/* Technical Spec & Card Metadata Strip */}
              <div className="rounded-lg border border-[#222222] bg-[#0A0A0A] p-3 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2 text-white font-medium">
                    <span>{formYear || selectedAsset?.releaseYear || "—"}</span>
                    {selectedAsset?.durationSeconds ? (
                      <>
                        <span className="text-[#444444]">•</span>
                        <span className="text-[#AAAAAA]">{formatDuration(selectedAsset.durationSeconds)}</span>
                      </>
                    ) : null}
                    {selectedAsset?.quality?.fps ? (
                      <>
                        <span className="text-[#444444]">•</span>
                        <span className="text-[#888888]">{selectedAsset.quality.fps.toFixed(0)} fps</span>
                      </>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-1 text-[11px]">
                    {treatment?.url ? (
                      <span className="inline-flex items-center gap-1 font-medium text-[#33D17A]">
                        <Check className="h-3 w-3" />
                        Title Logo Active
                      </span>
                    ) : (
                      <span className="text-[#777777]">Text Typography</span>
                    )}
                  </div>
                </div>

                {/* Audio & Video Format Pills */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1.5 border-t border-[#1C1C1C] text-[10px] text-[#888888]">
                  {selectedAsset?.quality?.primary_width && selectedAsset?.quality?.primary_height ? (
                    <span className="rounded bg-[#161616] px-1.5 py-0.5 font-mono text-[#AAAAAA]">
                      {selectedAsset.quality.primary_width}×{selectedAsset.quality.primary_height}
                    </span>
                  ) : null}
                  {selectedAsset?.quality?.audio_channels ? (
                    <span className="rounded bg-[#161616] px-1.5 py-0.5 font-mono text-[#AAAAAA]">
                      {selectedAsset.quality.audio_channels === 6 ? "5.1 Surround" : `${selectedAsset.quality.audio_channels}ch`}
                    </span>
                  ) : null}
                  {selectedAsset?.quality?.audio_label ? (
                    <span className="rounded bg-[#161616] px-1.5 py-0.5 font-mono text-[#AAAAAA]">
                      {selectedAsset.quality.audio_label}
                    </span>
                  ) : null}
                  {selectedAsset?.quality?.languages && selectedAsset.quality.languages.length > 0 ? (
                    <span className="rounded bg-[#161616] px-1.5 py-0.5 font-mono text-[#888888]">
                      {selectedAsset.quality.languages.length} {selectedAsset.quality.languages.length === 1 ? "track" : "tracks"}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>

            {/* Folder Containment Architecture Notice */}
            <div className="rounded-md border border-[#222222] bg-[#0F0F0F] p-3 text-[11px] text-[#A8A8A8] space-y-1 leading-relaxed">
              <div className="font-sans tnum text-white text-[11px] font-semibold flex items-center gap-1.5">
                <Check className="h-3.5 w-3.5 text-status-completed" />
                Files
              </div>
              <p>
                Art is stored with the title and deleted with it.
              </p>
            </div>
          </div>

          {/* Right Column: Upload & Metadata Editing Form (7 Cols) */}
          <div className="space-y-4 lg:col-span-7">
            {/* Status Alert Banner (with smooth 4.5s persistence and dismiss button) */}
            {statusMessage && (
              <div
                className={`flex items-center justify-between rounded-md border p-3.5 text-xs transition-colors duration-150 ${
                  statusMessage.type === "success"
                    ? "border-[#33D17A]/35 bg-[#33D17A]/10 text-white"
                    : "border-[#FF4D4D]/40 bg-[#FF4D4D]/10 text-white"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  {statusMessage.type === "success" ? (
                    <Check className="h-4 w-4 shrink-0 text-[#33D17A]" />
                  ) : (
                    <AlertCircle className="h-4 w-4 shrink-0 text-[#FF5C5C]" />
                  )}
                  <span className="font-medium">{statusMessage.text}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setStatusMessage(null)}
                  className="sr-focusable rounded p-1 text-[#A8A8A8] transition-colors duration-150 ease-out hover:text-white"
                  aria-label="Dismiss message"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* Cover Card */}
            <div className="rounded-xl border border-architectural-subtle bg-surface p-5 space-y-4">
              <div className="flex items-center gap-2">
                <ImageIcon className="h-4 w-4 text-[#888888]" />
                <h3 className="font-sans text-[15px] font-semibold text-white">Cover</h3>
              </div>

              {/* Upload Drop Zone */}
              <div
                onClick={() => fileInputRef.current?.click()}
                className="group flex flex-col items-center justify-center rounded-md border border-dashed border-architectural-subtle bg-[#000000] p-6 text-center cursor-pointer transition-colors hover:border-[#333333] hover:bg-[#000000]"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/webp,image/jpeg,image/png"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[#222222] text-[#888888] transition-colors duration-150 ease-out group-hover:text-white">
                  <Upload className="h-5 w-5" />
                </div>
                <p className="mt-2 text-xs font-medium text-white">
                  Choose or drop a cover
                </p>
                <p className="mt-1 font-sans tnum text-[10px] text-text-tertiary">
                  16:9 · WebP, JPEG, PNG
                </p>
                {isUploading && (
                  <p className="mt-2 font-sans tnum text-xs text-white">
                    Uploading…
                  </p>
                )}
              </div>

              {/* URL Alternative */}
              <div className="space-y-1.5 pt-2">
                <label className="flex items-center gap-1.5 font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
                  <Link2 className="h-3 w-3" />
                  <span>Or paste image URL</span>
                </label>
                <input
                  type="text"
                  value={formPosterUrl}
                  onChange={(e) => {
                    setFormPosterUrl(e.target.value);
                    setPreviewImage(e.target.value || null);
                  }}
                  placeholder="/media/.../thumbnails/poster.webp or https://..."
                  className="sr-focusable h-10 w-full rounded-md border border-[#333333] bg-[#000000] px-3 font-sans text-[13px] text-white placeholder:text-[#666666] outline-none focus:border-[#3A3A3A]"
                />
              </div>
            </div>

            {/* Title art Studio */}
            {selectedAsset && (
              <TitleTreatmentStudio
                assetId={selectedAsset.id}
                assetTitle={selectedAsset.title}
                posterUrl={previewImage}
                onSaved={() => {
                  void loadTreatment(selectedAsset.id);
                }}
              />
            )}

            {/* Core Metadata Form */}
            <form onSubmit={handleSave} className="rounded-xl border border-architectural-subtle bg-surface p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[#888888]" />
                <h3 className="font-sans text-[15px] font-semibold text-white">Details</h3>
              </div>

              {/* Title & Year */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="sm:col-span-2 space-y-1.5">
                  <label className="font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">Title</label>
                  <input
                    type="text"
                    value={formTitle}
                    onChange={(e) => setFormTitle(e.target.value)}
                    required
                    placeholder="e.g. Dune"
                    className="sr-focusable h-10 w-full rounded-md border border-[#333333] bg-[#000000] px-3 font-sans text-[13px] text-white placeholder:text-[#666666] outline-none focus:border-[#3A3A3A]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">Year</label>
                  <input
                    type="number"
                    value={formYear}
                    onChange={(e) => setFormYear(e.target.value)}
                    placeholder="2026"
                    min="1900"
                    max="2100"
                    className="sr-focusable h-10 w-full rounded-md border border-[#333333] bg-[#000000] px-3 font-sans text-[13px] text-white placeholder:text-[#666666] outline-none focus:border-[#3A3A3A]"
                  />
                </div>
              </div>

              {/* Synopsis / Overview */}
              <div className="space-y-1.5">
                <label className="font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">Description</label>
                <textarea
                  rows={4}
                  value={formSynopsis}
                  onChange={(e) => setFormSynopsis(e.target.value)}
                  placeholder="A quiet drama about…"
                  className="sr-focusable w-full rounded-md border border-[#333333] bg-[#000000] p-3 font-sans text-[13px] leading-relaxed text-white placeholder:text-[#666666] outline-none focus:border-[#3A3A3A]"
                />
              </div>

              {/* Submit Row with visual checkmark state */}
              <div className="flex items-center justify-end gap-3 pt-3 border-t border-architectural-subtle">
                <button
                  type="submit"
                  disabled={isSaving}
                  className={`flex items-center gap-2 rounded px-6 py-2.5 text-xs font-semibold transition-colors duration-150 outline-none ${
                    justSaved
                      ? "bg-white text-black"
                      : "bg-white text-black hover:bg-[#E8E8E8]"
                  } disabled:opacity-50`}
                >
                  {isSaving ? (
                    <span>Saving…</span>
                  ) : justSaved ? (
                    <span>Saved</span>
                  ) : (
                    <span>Save changes</span>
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
