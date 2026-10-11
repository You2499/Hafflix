"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  Info,
  Pencil,
  Sparkles,
  X,
  User,
  Clapperboard,
  Video,
  Compass,
  Mountain,
  Trophy,
  Flame,
  Zap,
  Shield,
  Sword,
  Popcorn,
  Car,
  Star,
  Heart,
  Film,
  Loader2,
} from "lucide-react";
import { QualityBadges } from "../library/QualityBadges";
import type { LibraryAsset, SpotlightChip } from "@/types/v3";
import { formatDuration } from "@/lib/formatters";
import { apiFetch } from "@/lib/api-client";
import { SkeletonTable } from "@/components/primitives/Skeleton";
import { Dropdown, type DropdownOption } from "@/components/primitives/Dropdown";

interface SyncHealth {
  tracks: Array<{ rendition_id: string; kind: string; duration_seconds: number }>;
  spread_seconds: number;
  passed: boolean;
}

interface ChipSuggestion {
  text: string;
  icon: string;
  label: string;
  category: string;
}

interface ChipSuggestionsResponse {
  assetId: string;
  title: string;
  currentChips: SpotlightChip[];
  suggestionsChipA: ChipSuggestion[];
  suggestionsChipB?: ChipSuggestion[];
}

interface LibraryManagerProps {
  library: LibraryAsset[];
  onSetSpotlight?: (assetId: string | null) => Promise<void>;
  onRefresh?: () => void;
  isLoading?: boolean;
}

function renderChipIcon(name: string, className = "h-3.5 w-3.5 shrink-0") {
  const key = (name || "").toLowerCase().trim();
  switch (key) {
    case "user":
    case "users":
      return <User className={`${className} text-zinc-300`} aria-hidden="true" />;
    case "clapperboard":
      return <Clapperboard className={`${className} text-amber-400`} aria-hidden="true" />;
    case "video":
      return <Video className={`${className} text-sky-400`} aria-hidden="true" />;
    case "compass":
      return <Compass className={`${className} text-teal-400`} aria-hidden="true" />;
    case "mountain":
      return <Mountain className={`${className} text-teal-300`} aria-hidden="true" />;
    case "trophy":
      return <Trophy className={`${className} text-amber-400`} aria-hidden="true" />;
    case "flame":
    case "fire":
      return <Flame className={`${className} text-orange-400`} aria-hidden="true" />;
    case "zap":
    case "lightning":
      return <Zap className={`${className} text-yellow-400`} aria-hidden="true" />;
    case "shield":
      return <Shield className={`${className} text-emerald-400`} aria-hidden="true" />;
    case "sword":
    case "swords":
      return <Sword className={`${className} text-rose-400`} aria-hidden="true" />;
    case "popcorn":
      return <Popcorn className={`${className} text-amber-300`} aria-hidden="true" />;
    case "car":
      return <Car className={`${className} text-cyan-400`} aria-hidden="true" />;
    case "star":
      return <Star className={`${className} text-yellow-300`} aria-hidden="true" />;
    case "heart":
      return <Heart className={`${className} text-rose-400`} aria-hidden="true" />;
    case "film":
      return <Film className={`${className} text-zinc-300`} aria-hidden="true" />;
    case "sparkles":
    case "sparkle":
    default:
      return <Sparkles className={`${className} text-amber-300`} aria-hidden="true" />;
  }
}

const CHIP_ICON_OPTIONS: DropdownOption[] = [
  { value: "user", label: "Star / Cast", icon: renderChipIcon("user", "h-4 w-4") },
  { value: "clapperboard", label: "Director", icon: renderChipIcon("clapperboard", "h-4 w-4") },
  { value: "video", label: "Cinema / Camera", icon: renderChipIcon("video", "h-4 w-4") },
  { value: "compass", label: "Expedition / True Story", icon: renderChipIcon("compass", "h-4 w-4") },
  { value: "mountain", label: "Summit / Adventure", icon: renderChipIcon("mountain", "h-4 w-4") },
  { value: "trophy", label: "Achievement / Award", icon: renderChipIcon("trophy", "h-4 w-4") },
  { value: "flame", label: "Intense / Action", icon: renderChipIcon("flame", "h-4 w-4") },
  { value: "shield", label: "Hero / Sci-Fi", icon: renderChipIcon("shield", "h-4 w-4") },
  { value: "sword", label: "Conflict / Epic", icon: renderChipIcon("sword", "h-4 w-4") },
  { value: "zap", label: "Adrenaline / Fast", icon: renderChipIcon("zap", "h-4 w-4") },
  { value: "popcorn", label: "Blockbuster", icon: renderChipIcon("popcorn", "h-4 w-4") },
  { value: "car", label: "Chase / Speed", icon: renderChipIcon("car", "h-4 w-4") },
  { value: "star", label: "Classic / Spotlight", icon: renderChipIcon("star", "h-4 w-4") },
  { value: "sparkles", label: "Highlight", icon: renderChipIcon("sparkles", "h-4 w-4") },
];

export const LibraryManager: React.FC<LibraryManagerProps> = ({
  library,
  onSetSpotlight,
  onRefresh,
  isLoading = false,
}) => {
  const [inspectingAsset, setInspectingAsset] = useState<LibraryAsset | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [linkReachable, setLinkReachable] = useState<Record<string, boolean>>({});
  const [syncHealth, setSyncHealth] = useState<Record<string, SyncHealth> | null>(null);

  // ── Chip Editor Modal State ──
  const [editingChipsAsset, setEditingChipsAsset] = useState<LibraryAsset | null>(null);
  const [chipAText, setChipAText] = useState("");
  const [chipAIcon, setChipAIcon] = useState("user");
  const [chipBText, setChipBText] = useState("");
  const [chipBIcon, setChipBIcon] = useState("sparkles");
  const [suggestionsA, setSuggestionsA] = useState<ChipSuggestion[]>([]);
  const [suggestionsB, setSuggestionsB] = useState<ChipSuggestion[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [isSavingChips, setIsSavingChips] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // A/V sync health per title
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
            { label: "HEVC SDR", url: `/media/${inspectingAsset.id}/master-hevc-sdr.m3u8` },
            { label: "HEVC HDR10", url: `/media/${inspectingAsset.id}/master-hevc-hdr10.m3u8` },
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
    const ticket =
      typeof sessionStorage !== "undefined" && inspectingAsset
        ? sessionStorage.getItem(`hafflix_ticket_${inspectingAsset.id}`)
        : null;
    const authHeaders: Record<string, string> = ticket
      ? { Authorization: `Bearer ${ticket}`, "x-playback-ticket": ticket }
      : {};

    void Promise.all(
      urls.map((url) =>
        fetch(url, {
          method: "HEAD",
          cache: "no-store",
          credentials: "include",
          headers: authHeaders,
        })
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

  // Open Chip Editor
  const openChipEditor = (asset: LibraryAsset) => {
    const current = asset.spotlightChips ?? asset.spotlight_chips ?? [];
    const a = current[0] || { text: "", icon: "user" };
    const b = current[1] || { text: "", icon: "sparkles" };
    setChipAText(a.text);
    setChipAIcon(a.icon || "user");
    setChipBText(b.text);
    setChipBIcon(b.icon || "sparkles");
    setEditingChipsAsset(asset);
    setSaveSuccess(false);
    setSaveError(null);
    setSuggestionsA([]);
    setSuggestionsB([]);
    setLoadingSuggestions(true);

    apiFetch<ChipSuggestionsResponse>(`/api/v3/assets/${asset.id}/chip-suggestions`)
      .then((data) => {
        if (data?.suggestionsChipA) {
          setSuggestionsA(data.suggestionsChipA);
        }
        if (data?.suggestionsChipB) {
          setSuggestionsB(data.suggestionsChipB);
        }
      })
      .catch((err) => {
        console.warn("Failed to load chip suggestions:", err);
      })
      .finally(() => {
        setLoadingSuggestions(false);
      });
  };

  // Save Chips
  const handleSaveChips = async () => {
    if (!editingChipsAsset) return;
    setIsSavingChips(true);
    setSaveError(null);
    try {
      const payload = {
        chips: [
          { text: chipAText.trim(), icon: chipAIcon },
          { text: chipBText.trim(), icon: chipBIcon },
        ],
      };
      await apiFetch<{ success: boolean; spotlightChips: SpotlightChip[] }>(
        `/api/v3/assets/${editingChipsAsset.id}/chips`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );
      setSaveSuccess(true);
      if (onRefresh) {
        onRefresh();
      }
      setTimeout(() => {
        setEditingChipsAsset(null);
        setSaveSuccess(false);
      }, 700);
    } catch (err: any) {
      setSaveError(err?.message || "Failed to save editorial chips.");
    } finally {
      setIsSavingChips(false);
    }
  };

  const activeSpotlightAsset = library.find((a) => a.isSpotlight);

  return (
    <div className="space-y-6 font-sans">
      {/* ── Redesigned TITLES & Spotlight Banner ── */}
      <div className="relative overflow-hidden rounded-[16px] border border-[#262626] bg-gradient-to-r from-[#171717] via-[#141414] to-[#111111] p-5 shadow-xl">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="font-sans text-[15px] font-bold tracking-wider text-white uppercase">
                Titles
              </h2>
              <span className="h-3.5 w-px bg-[#333333]" aria-hidden="true" />
              {activeSpotlightAsset ? (
                <div className="inline-flex items-center gap-2 rounded-full border border-amber-500/40 bg-amber-500/15 px-3 py-1 font-sans text-xs text-amber-200 shadow-[0_0_15px_rgba(245,158,11,0.2)]">
                  <Sparkles className="h-3.5 w-3.5 fill-amber-400 text-amber-400 shrink-0" />
                  <span>
                    Pinned Hero: <strong className="font-semibold text-white">{activeSpotlightAsset.title}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => onSetSpotlight?.(null)}
                    className="ml-1 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-400 underline transition-colors hover:text-white"
                  >
                    Reset to Auto
                  </button>
                </div>
              ) : (
                <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 font-sans text-xs text-emerald-300">
                  <span className="relative flex h-2 w-2">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                  </span>
                  <span className="font-medium tracking-wide">Spotlight: Auto-Curated</span>
                  <span className="text-[11px] text-emerald-400/70 hidden md:inline">· Dynamic TMDB Talent Pedigree</span>
                </div>
              )}
            </div>
            <p className="text-xs text-[#8E8E8E] max-w-[85ch]">
              Every published title features dynamic talent pedigree and visceral cinematic hooks curated on ingest. Click any chip below to view career highlights or pick alternatives.
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div className="rounded-[10px] border border-[#282828] bg-[#1A1A1A] px-3 py-1.5 text-right font-sans">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#777777] block">Library Status</span>
              <span className="tnum text-xs font-semibold text-white">
                {library.length} {library.length === 1 ? "title" : "titles"} ready
              </span>
            </div>
          </div>
        </div>
      </div>

      {isLoading ? (
        <SkeletonTable rows={6} label="Loading library" />
      ) : library.length === 0 ? (
        <div className="rounded-[14px] border border-[#222222] bg-[#181818] p-12 text-center font-sans text-sm text-[#888888]">
          No titles yet. Ingest a file in Admin to get started.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-[14px] border border-[#222222] bg-[#181818]">
          <table className="w-full min-w-[960px] text-left font-sans text-[13px]">
            <thead>
              <tr className="h-10 border-b border-[#242424] font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888] bg-[#141414]/90">
                <th className="px-4 font-medium">Title</th>
                <th className="px-4 font-medium min-w-[340px]">Editorial Spotlight Chips</th>
                <th className="px-4 font-medium">Duration</th>
                <th className="px-4 font-medium">Quality</th>
                <th className="px-4 font-medium">A/V Sync</th>
                <th className="px-4 font-medium">Hero Pin</th>
                <th className="px-4 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {library.map((asset) => {
                const artSrc =
                  asset.titleTreatmentSourceUrl ||
                  `/media/${asset.id}/title-treatment-source.webp` ||
                  asset.posterUrl;

                const chips = asset.spotlightChips ?? asset.spotlight_chips ?? [];
                const chipA = chips[0] || null;
                const chipB = chips[1] || null;

                return (
                  <tr
                    key={asset.id}
                    className="border-b border-[#1A1A1A] transition-colors duration-150 ease-out last:border-0 hover:bg-[#202020]/50"
                  >
                    {/* Title & Artwork */}
                    <td className="px-4 py-3">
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
                        <div className="min-w-0 max-w-[220px]">
                          <p className="truncate font-sans text-[13px] font-medium text-white" title={asset.title}>
                            {asset.title}
                          </p>
                          <p className="tnum font-sans text-[11px] text-[#888888] font-mono select-all">
                            <span className="font-sans font-medium text-[#666666]">Asset ID: </span>
                            {asset.id}
                          </p>
                        </div>
                      </div>
                    </td>

                    {/* Editorial Spotlight Chips */}
                    <td className="px-4 py-3">
                      <div
                        onClick={() => openChipEditor(asset)}
                        className="group flex flex-col gap-1.5 cursor-pointer max-w-[360px]"
                        title="Click to edit chips or view talent suggestions"
                      >
                        {/* Chip A: Talent / Pedigree */}
                        {chipA ? (
                          <div className="inline-flex items-center gap-2 rounded-[6px] border border-[#2D2D2D] bg-[#121212] px-2.5 py-1 text-xs text-zinc-200 transition-colors group-hover:border-[#4A4A4A] group-hover:bg-[#181818]">
                            {renderChipIcon(chipA.icon)}
                            <span className="truncate max-w-[260px] font-medium">{chipA.text}</span>
                            <span className="ml-auto rounded bg-[#1F1F1F] px-1 py-0.2 text-[9px] font-mono uppercase tracking-wider text-[#888888] shrink-0">
                              Pedigree
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs text-[#555555] italic">No talent chip</span>
                        )}

                        {/* Chip B: Cinematic Hook */}
                        {chipB ? (
                          <div className="inline-flex items-center gap-2 rounded-[6px] border border-[#2D2D2D] bg-[#121212] px-2.5 py-1 text-xs text-zinc-300 transition-colors group-hover:border-[#4A4A4A] group-hover:bg-[#181818]">
                            {renderChipIcon(chipB.icon)}
                            <span className="truncate max-w-[260px]">{chipB.text}</span>
                            <span className="ml-auto rounded bg-[#1F1F1F] px-1 py-0.2 text-[9px] font-mono uppercase tracking-wider text-[#888888] shrink-0">
                              Hook
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs text-[#555555] italic">No cinematic hook</span>
                        )}
                      </div>
                    </td>

                    {/* Duration */}
                    <td className="tnum px-4 font-sans text-xs text-[#A8A8A8]">
                      {formatDuration(asset.durationSeconds)}
                    </td>

                    {/* Quality */}
                    <td className="px-4">
                      <QualityBadges quality={asset.quality} />
                    </td>

                    {/* A/V Sync */}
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
                          return <span className="font-sans text-xs text-[#555555]">n/a</span>;
                        }
                        const ok = health.passed;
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

                    {/* Hero Pin Feature */}
                    <td className="px-4">
                      {asset.isSpotlight ? (
                        <button
                          type="button"
                          onClick={() => onSetSpotlight?.(null)}
                          className="inline-flex items-center gap-1.5 rounded-[8px] border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 font-sans text-[11px] font-semibold text-amber-300 shadow-[0_0_12px_rgba(245,158,11,0.18)] transition-all duration-150 ease-out hover:bg-amber-500/25"
                        >
                          <Sparkles className="h-3 w-3 fill-amber-400 text-amber-400 shrink-0" />
                          <span>Pinned</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onSetSpotlight?.(asset.id)}
                          className="inline-flex items-center gap-1.5 rounded-[8px] border border-[#333333] bg-transparent px-2.5 py-1 font-sans text-[11px] font-medium text-[#777777] transition-all duration-150 ease-out hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300"
                        >
                          <Sparkles className="h-3 w-3 text-current shrink-0" />
                          <span>Pin Hero</span>
                        </button>
                      )}
                    </td>

                    {/* Actions (Play button REMOVED) */}
                    <td className="px-4">
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => openChipEditor(asset)}
                          className="sr-focusable flex h-8 items-center gap-1.5 rounded-[8px] border border-[#333333] bg-[#222222] px-3 font-sans text-xs font-medium text-white transition-colors duration-150 ease-out hover:border-[#555555] hover:bg-[#2A2A2A]"
                        >
                          <Pencil className="h-3 w-3 text-amber-400" />
                          <span>Edit Chips</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setInspectingAsset(asset)}
                          className="sr-focusable flex h-8 items-center gap-1 rounded-[8px] border border-[#333333] bg-[#1E1E1E] px-2.5 font-sans text-xs font-medium text-[#A8A8A8] transition-colors duration-150 ease-out hover:text-white"
                        >
                          <Info className="h-3 w-3" />
                          <span>Streams</span>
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

      {/* ── Chip Editor & Alternative Suggestions Modal ── */}
      {editingChipsAsset && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm font-sans">
          <div className="w-full max-w-[620px] max-h-[90vh] overflow-y-auto rounded-[18px] border border-[#333333] bg-[#161616] p-6 shadow-2xl">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-[#242424] pb-4">
              <div>
                <h3 className="font-sans text-[16px] font-semibold text-white flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-amber-400" />
                  Editorial Spotlight Chips
                </h3>
                <p className="tnum font-sans text-xs text-[#888888] mt-0.5">
                  {editingChipsAsset.title} ({editingChipsAsset.releaseYear || "Unknown Year"})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingChipsAsset(null)}
                aria-label="Close"
                className="sr-focusable rounded-[8px] p-1 text-[#888888] transition-colors duration-150 ease-out hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Live Billboard Mini Preview */}
            <div className="mt-4 rounded-[12px] border border-[#2B2B2B] bg-[#0C0C0C] p-3.5">
              <span className="text-[10px] font-mono uppercase tracking-wider text-[#666666] block mb-2">
                Billboard Spotlight Preview
              </span>
              <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center">
                {chipAText && (
                  <div className="inline-flex items-center gap-2 rounded-[8px] border border-white/20 bg-black/60 backdrop-blur-md px-3.5 py-1.5 text-xs font-medium text-white shadow-sm">
                    {renderChipIcon(chipAIcon)}
                    <span>{chipAText}</span>
                  </div>
                )}
                {chipBText && (
                  <div className="inline-flex items-center gap-2 rounded-[8px] border border-white/20 bg-black/60 backdrop-blur-md px-3.5 py-1.5 text-xs font-medium text-white/95 shadow-sm">
                    {renderChipIcon(chipBIcon)}
                    <span>{chipBText}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="mt-5 space-y-5">
              {/* ── Chip A: Talent & Pedigree Section ── */}
              <div className="space-y-2 rounded-[12px] border border-[#282828] bg-[#1A1A1A] p-4">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
                    <User className="h-3.5 w-3.5" />
                    Chip A · Talent / Pedigree / Star Power
                  </label>
                  <span className={`text-[11px] font-mono ${chipAText.length > 48 ? "text-rose-400 font-bold" : "text-[#777777]"}`}>
                    {chipAText.length} / 48 chars
                  </span>
                </div>

                <div className="flex items-center gap-2.5">
                  <input
                    type="text"
                    value={chipAText}
                    maxLength={48}
                    onChange={(e) => setChipAText(e.target.value)}
                    placeholder="e.g. Starring Tom Holland & Zendaya"
                    className="flex-1 h-10 rounded-[12px] border border-[#2A2A2A] bg-[#0E0E0E] px-3.5 text-[13px] text-white placeholder-[#555555] transition-colors focus:border-amber-500 focus:outline-none"
                  />
                  <div className="w-[210px] shrink-0">
                    <Dropdown
                      value={chipAIcon}
                      options={CHIP_ICON_OPTIONS}
                      onChange={setChipAIcon}
                      ariaLabel="Chip A Icon"
                    />
                  </div>
                </div>

                {/* ── Alternative Suggestions for Chip A ── */}
                <div className="mt-3 pt-3 border-t border-[#262626]">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[11px] font-medium text-[#A0A0A0] flex items-center gap-1">
                      <Sparkles className="h-3 w-3 text-amber-400" />
                      Alternative Suggestions from TMDB Dossier:
                    </span>
                    {loadingSuggestions && (
                      <span className="text-[10px] text-[#777777] flex items-center gap-1">
                        <Loader2 className="h-3 w-3 animate-spin" /> Loading suggestions...
                      </span>
                    )}
                  </div>

                  {loadingSuggestions ? (
                    <div className="flex gap-2 animate-pulse">
                      <div className="h-7 w-32 rounded-[6px] bg-[#242424]" />
                      <div className="h-7 w-40 rounded-[6px] bg-[#242424]" />
                    </div>
                  ) : suggestionsA.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {suggestionsA.map((sug, idx) => {
                        const isSelected = chipAText === sug.text;
                        return (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => {
                              setChipAText(sug.text);
                              setChipAIcon(sug.icon);
                            }}
                            className={`group inline-flex items-center gap-1.5 rounded-[8px] border px-2.5 py-1 text-xs transition-all ${
                              isSelected
                                ? "border-amber-500/80 bg-amber-500/20 text-white font-medium shadow-sm"
                                : "border-[#333333] bg-[#121212] text-[#B0B0B0] hover:border-[#555555] hover:bg-[#202020] hover:text-white"
                            }`}
                          >
                            {renderChipIcon(sug.icon, "h-3 w-3")}
                            <span>{sug.text}</span>
                            <span className="ml-1 rounded bg-[#222222] px-1 py-0.2 text-[9px] uppercase tracking-wider text-[#777777]">
                              {sug.category}
                            </span>
                            {isSelected && <Check className="h-3 w-3 text-amber-400 ml-0.5" />}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <span className="text-[11px] text-[#666666] italic">
                      No TMDB alternative suggestions found for this title.
                    </span>
                  )}
                </div>
              </div>

              {/* ── Chip B: Cinematic Hook Section ── */}
              <div className="space-y-2 rounded-[12px] border border-[#282828] bg-[#1A1A1A] p-4">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold uppercase tracking-wider text-rose-400 flex items-center gap-1.5">
                    <Flame className="h-3.5 w-3.5" />
                    Chip B · Cinematic Narrative Hook / Question
                  </label>
                  <span className={`text-[11px] font-mono ${chipBText.length > 60 ? "text-rose-400 font-bold" : "text-[#777777]"}`}>
                    {chipBText.length} / 60 chars
                  </span>
                </div>

                <div className="flex items-center gap-2.5">
                  <input
                    type="text"
                    value={chipBText}
                    maxLength={60}
                    onChange={(e) => setChipBText(e.target.value)}
                    placeholder="e.g. Is the pursuit of glory worth a frozen grave?"
                    className="flex-1 h-10 rounded-[12px] border border-[#2A2A2A] bg-[#0E0E0E] px-3.5 text-[13px] text-white placeholder-[#555555] transition-colors focus:border-rose-500 focus:outline-none"
                  />
                  <div className="w-[210px] shrink-0">
                    <Dropdown
                      value={chipBIcon}
                      options={CHIP_ICON_OPTIONS}
                      onChange={setChipBIcon}
                      ariaLabel="Chip B Icon"
                    />
                  </div>
                </div>

                {/* ── Alternative Suggestions for Chip B (Screenplay & Media) ── */}
                <div className="mt-3 pt-3 border-t border-[#262626]">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[11px] font-medium text-[#A0A0A0] flex items-center gap-1">
                      <Sparkles className="h-3 w-3 text-rose-400" />
                      Alternative Hooks from Screenplay & Audio:
                    </span>
                    {loadingSuggestions && (
                      <span className="text-[10px] text-[#777777] flex items-center gap-1">
                        <Loader2 className="h-3 w-3 animate-spin" /> Loading suggestions...
                      </span>
                    )}
                  </div>

                  {loadingSuggestions ? (
                    <div className="flex gap-2 animate-pulse">
                      <div className="h-7 w-32 rounded-[6px] bg-[#242424]" />
                      <div className="h-7 w-40 rounded-[6px] bg-[#242424]" />
                    </div>
                  ) : suggestionsB.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {suggestionsB.map((sug, idx) => {
                        const isSelected = chipBText === sug.text;
                        return (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => {
                              setChipBText(sug.text);
                              setChipBIcon(sug.icon);
                            }}
                            className={`group inline-flex items-center gap-1.5 rounded-[8px] border px-2.5 py-1 text-xs transition-all ${
                              isSelected
                                ? "border-rose-500/80 bg-rose-500/20 text-white font-medium shadow-sm"
                                : "border-[#333333] bg-[#121212] text-[#B0B0B0] hover:border-[#555555] hover:bg-[#202020] hover:text-white"
                            }`}
                          >
                            {renderChipIcon(sug.icon, "h-3 w-3")}
                            <span>{sug.text}</span>
                            <span className="ml-1 rounded bg-[#222222] px-1 py-0.2 text-[9px] uppercase tracking-wider text-[#777777]">
                              {sug.category}
                            </span>
                            {isSelected && <Check className="h-3 w-3 text-rose-400 ml-0.5" />}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <span className="text-[11px] text-[#666666] italic">
                      No synthesized hook suggestions available for this title.
                    </span>
                  )}
                </div>

                <p className="text-[11px] text-[#777777] italic">
                  Tip: Chip B captures the protagonist&apos;s dramatic stakes or a visceral craft hook. Guaranteed 100% catalog-unique.
                </p>
              </div>
            </div>

            {/* Error / Success Feedback */}
            {saveError && (
              <div className="mt-3 rounded-[8px] border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-300">
                {saveError}
              </div>
            )}
            {saveSuccess && (
              <div className="mt-3 rounded-[8px] border border-emerald-500/40 bg-emerald-500/10 p-2.5 text-xs text-emerald-300 flex items-center gap-1.5">
                <Check className="h-4 w-4" /> Chips saved and synced to Convex!
              </div>
            )}

            {/* Modal Actions */}
            <div className="mt-6 flex items-center justify-end gap-3 border-t border-[#242424] pt-4">
              <button
                type="button"
                onClick={() => setEditingChipsAsset(null)}
                className="sr-focusable rounded-[8px] border border-[#333333] bg-transparent px-4 py-2 font-sans text-xs font-medium text-[#A8A8A8] transition-colors hover:bg-[#222222] hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSavingChips || !chipAText || !chipBText}
                onClick={handleSaveChips}
                className="sr-focusable inline-flex items-center gap-1.5 rounded-[8px] bg-white px-4 py-2 font-sans text-xs font-semibold text-black transition-all hover:bg-[#E8E8E8] disabled:opacity-50"
              >
                {isSavingChips ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    <span>Save &amp; Sync to Convex</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Streams Inspector Modal ── */}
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
                        {reachable === false && <span className="text-[#666666]">(not generated)</span>}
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
    </div>
  );
};
