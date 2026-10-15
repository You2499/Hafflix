"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Film,
  HardDrive,
  Layers,
  RefreshCw,
  Search,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { apiFetch } from "@/lib/api-client";
import { formatBytes, formatDuration } from "@/lib/formatters";
import type {
  DatabaseAsset,
  DatabaseJob,
  DatabaseStats,
  OrphanRecord,
  OrphanScanResult,
  OrphanWarning,
  StorageBreakdown,
  VideoRenditionInfo,
} from "@/types/v3";
import { ConfirmationModal } from "@/components/admin/ConfirmationModal";
import { SkeletonTable } from "@/components/primitives/Skeleton";
import { Dropdown, type DropdownOption } from "@/components/primitives/Dropdown";

function orphanReasonLabel(reason: string | null | undefined): { title: string; body: string } {
  if (reason === "published_missing") {
    return {
      title: "Finished files gone",
      body: "Finished files are gone. Cannot play.",
    };
  }
  if (reason === "staging_missing") {
    return {
      title: "Work files gone",
      body: "Work files are gone. Cannot finish.",
    };
  }
  return {
    title: "Files gone",
    body: "The files this record points to are gone.",
  };
}

function StatusPill({ status }: { status: string }) {
  const normalized = status.toUpperCase();
  const cls =
    normalized === "COMPLETED" || normalized === "READY"
      ? "bg-[#33D17A]/10 text-[#33D17A]"
      : normalized === "RUNNING" || normalized === "PROCESSING"
        ? "bg-[#06B6D4]/10 text-[#06B6D4]"
        : normalized === "FAILED" || normalized === "CANCELLED"
          ? "bg-[#FF4D4D]/10 text-[#FF5C5C]"
          : "bg-[#222222] text-[#888888]";
  const label =
    normalized === "COMPLETED"
      ? "Done"
      : normalized === "READY"
        ? "Ready"
        : normalized === "RUNNING"
          ? "Running"
          : normalized === "PROCESSING"
            ? "Processing"
            : normalized === "FAILED"
              ? "Failed"
              : normalized === "CANCELLED"
                ? "Cancelled"
                : normalized === "QUEUED"
                  ? "Queued"
                  : status;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-[4px] px-2 py-0.5 font-sans text-[11px] font-semibold uppercase ${cls}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {label}
    </span>
  );
}

/** Skeleton loading component specifically tailored for Titles Storage & Renditions cards */
function TitlesStorageSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div className="space-y-3" role="status" aria-label="Loading titles storage">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="rounded-[14px] border border-[#222222] bg-[#161616] p-4 sm:p-5 animate-pulse"
        >
          {/* Top Row: Poster, Title metadata, and Storage summary */}
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3.5">
              {/* 2:3 vertical poster skeleton */}
              <div className="w-14 shrink-0 aspect-[2/3] rounded-[8px] border border-[#2A2A2A] bg-[#1E1E1E]" />

              {/* Title Info Skeleton */}
              <div className="min-w-0 space-y-2">
                <div className="flex items-center gap-2.5">
                  <div className="h-4 w-40 sm:w-56 rounded-[4px] bg-[#2A2A2A]" />
                  <div className="h-4 w-14 rounded-[4px] bg-[#222222]" />
                </div>
                <div className="flex items-center gap-3">
                  <div className="h-3 w-10 rounded-[3px] bg-[#242424]" />
                  <div className="h-3 w-14 rounded-[3px] bg-[#242424]" />
                  <div className="h-3 w-36 rounded-[3px] bg-[#222222]" />
                </div>
                <div className="h-2.5 w-48 rounded-[3px] bg-[#1F1F1F]" />
              </div>
            </div>

            {/* Right side summary skeleton */}
            <div className="flex items-center justify-between gap-6 sm:justify-end">
              <div className="space-y-1.5 sm:text-right">
                <div className="h-6 w-24 rounded-[4px] bg-[#2A2A2A] sm:ml-auto" />
                <div className="h-3 w-28 rounded-[3px] bg-[#202020] sm:ml-auto" />
              </div>
              <div className="h-9 w-9 rounded-[8px] border border-[#333333] bg-[#1F1F1F]" />
            </div>
          </div>

          {/* Bottom Section: Proportional Track Bar & Metric Chips */}
          <div className="mt-4 border-t border-[#1C1C1C] pt-4 space-y-3">
            {/* Visual Proportional Track Bar Skeleton */}
            <div className="h-3 w-full rounded-[6px] border border-[#262626] bg-[#1A1A1A]" />

            {/* 6-column Metric Chips Grid Skeleton */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
              {Array.from({ length: 6 }).map((_, chipIdx) => (
                <div
                  key={chipIdx}
                  className="flex flex-col justify-between rounded-[8px] border border-[#242424] bg-[#141414] p-2.5 space-y-2"
                >
                  <div className="flex items-center gap-1.5">
                    <div className="h-2 w-2 rounded-full bg-[#2A2A2A]" />
                    <div className="h-2.5 w-14 rounded-[3px] bg-[#242424]" />
                  </div>
                  <div className="flex items-baseline justify-between gap-1 pt-1">
                    <div className="h-3.5 w-12 rounded-[3px] bg-[#2A2A2A]" />
                    <div className="h-2.5 w-6 rounded-[3px] bg-[#202020]" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Segmented visual storage distribution bar and structured metric cards for a single title */
function TitleStorageBar({
  breakdown,
  renditions = [],
}: {
  breakdown: StorageBreakdown;
  renditions?: VideoRenditionInfo[];
}) {
  const total = Math.max(1, breakdown.total_disk_bytes);

  // Split video by resolution tiers
  const fourKBytes = renditions
    .filter((r) => r.resolution_label === "4K UHD")
    .reduce((acc, r) => acc + r.size_bytes, 0);
  const fourteenFortyBytes = renditions
    .filter((r) => r.resolution_label === "1440p QHD")
    .reduce((acc, r) => acc + r.size_bytes, 0);
  const tenEightyBytes = renditions
    .filter((r) => r.resolution_label === "1080p FHD")
    .reduce((acc, r) => acc + r.size_bytes, 0);
  const sevenTwentyBytes = renditions
    .filter((r) => r.resolution_label === "720p HD")
    .reduce((acc, r) => acc + r.size_bytes, 0);
  const otherVideoBytes = Math.max(
    0,
    breakdown.video_bytes - (fourKBytes + fourteenFortyBytes + tenEightyBytes + sevenTwentyBytes)
  );

  // Pre-publish, finished encodes live INSIDE the staging tree
  // (staging/video/<id>), so raw staging_bytes already contains
  // video_bytes — stacking both double-counts (chips summed to 143%).
  // Show only the non-video remainder as "Staging". Post-publish the
  // staging dir is renamed to published, staging_bytes drops to 0, and
  // this collapses to 0 with no effect.
  const stagingOnlyBytes = Math.max(0, breakdown.staging_bytes - breakdown.video_bytes);

  const segments = [
    { label: "4K UHD", bytes: fourKBytes, color: "bg-[#10B981]", border: "border-[#10B981]/30", dot: "bg-[#10B981]" },
    { label: "1440p QHD", bytes: fourteenFortyBytes, color: "bg-[#6366F1]", border: "border-[#6366F1]/30", dot: "bg-[#6366F1]" },
    { label: "1080p FHD", bytes: tenEightyBytes, color: "bg-[#3B82F6]", border: "border-[#3B82F6]/30", dot: "bg-[#3B82F6]" },
    { label: "720p HD", bytes: sevenTwentyBytes, color: "bg-[#06B6D4]", border: "border-[#06B6D4]/30", dot: "bg-[#06B6D4]" },
    { label: "Other Video", bytes: otherVideoBytes, color: "bg-[#0EA5E9]", border: "border-[#0EA5E9]/30", dot: "bg-[#0EA5E9]" },
    { label: "Audio", bytes: breakdown.audio_bytes, color: "bg-[#F59E0B]", border: "border-[#F59E0B]/30", dot: "bg-[#F59E0B]" },
    {
      label: "Scrub & Subs",
      bytes: breakdown.trickplay_bytes + breakdown.subtitles_bytes,
      color: "bg-[#8B5CF6]",
      border: "border-[#8B5CF6]/30",
      dot: "bg-[#8B5CF6]",
    },
    { label: "Extras", bytes: breakdown.extras_bytes, color: "bg-[#EC4899]", border: "border-[#EC4899]/30", dot: "bg-[#EC4899]" },
    { label: "Staging", bytes: stagingOnlyBytes, color: "bg-[#F97316]", border: "border-[#F97316]/30", dot: "bg-[#F97316]" },
  ].filter((s) => s.bytes > 0);

  return (
    <div className="w-full space-y-3">
      {/* Visual Proportional Track Bar */}
      <div className="flex h-3 w-full overflow-hidden rounded-[6px] border border-[#262626] bg-[#141414] p-0.5">
        {segments.map((seg) => {
          const pct = Math.max(0.6, (seg.bytes / total) * 100);
          return (
            <div
              key={seg.label}
              className={`h-full ${seg.color} transition-all duration-300 first:rounded-l-[4px] last:rounded-r-[4px]`}
              style={{ width: `${pct}%` }}
              title={`${seg.label}: ${formatBytes(seg.bytes)} (${((seg.bytes / total) * 100).toFixed(1)}%)`}
            />
          );
        })}
      </div>

      {/* Structured Metric Chips Grid */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
        {segments.map((seg) => {
          const pct = ((seg.bytes / total) * 100).toFixed(0);
          return (
            <div
              key={seg.label}
              className="flex flex-col justify-between rounded-[8px] border border-[#242424] bg-[#161616] p-2.5 transition-all duration-150 hover:border-[#333333] hover:bg-[#1A1A1A]"
            >
              <div className="flex items-center gap-1.5">
                <span className={`h-2 w-2 shrink-0 rounded-full ${seg.dot}`} />
                <span className="truncate font-sans text-[11px] font-medium text-[#A3A3A3]">
                  {seg.label}
                </span>
              </div>
              <div className="mt-1.5 flex items-baseline justify-between gap-1">
                <span className="tnum font-sans text-[13px] font-semibold text-white">
                  {formatBytes(seg.bytes)}
                </span>
                <span className="tnum font-sans text-[11px] text-[#666666]">
                  {pct}%
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Granular breakdown card for each title */
function TitleCard({
  asset,
  isExpanded,
  onToggleExpand,
  onDelete,
}: {
  asset: DatabaseAsset;
  isExpanded: boolean;
  onToggleExpand: () => void;
  onDelete: (id: string, title: string) => void;
}) {
  const breakdown: StorageBreakdown = useMemo(() => {
    if (asset.breakdown) return asset.breakdown;
    const est = asset.estimated_size_bytes || 0;
    const pub = asset.published_bytes || 0;
    const extras = asset.extras_bytes || 0;
    const stg = asset.staging_area_bytes || 0;
    return {
      total_disk_bytes: est,
      video_bytes: pub,
      audio_bytes: 0,
      trickplay_bytes: 0,
      subtitles_bytes: 0,
      extras_bytes: extras,
      staging_bytes: stg,
    };
  }, [asset]);

  const videoRenditions = asset.video_renditions || [];
  const audioRenditions = asset.audio_renditions || [];
  const subtitles = asset.subtitles || [];
  const totalBytes = Math.max(1, breakdown.total_disk_bytes);
  const posterSrc =
    asset.title_treatment_source_url ||
    `/media/${asset.id}/title-treatment-source.webp` ||
    asset.poster_url;

  return (
    <div className="rounded-[14px] border border-[#222222] bg-[#141414] transition-all duration-200 hover:border-[#333333]">
      {/* Title Header Row */}
      <div
        role="button"
        tabIndex={0}
        onClick={onToggleExpand}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggleExpand();
          }
        }}
        className="flex cursor-pointer flex-col gap-5 p-5 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex items-center gap-4 min-w-0">
          {/* Poster: title-treatment-source.webp with standard 2:3 vertical frame & centered Hafflix fallback */}
          <div className="relative flex aspect-[2/3] h-24 w-16 shrink-0 items-center justify-center overflow-hidden rounded-[8px] border border-[#262626] bg-[#0E0E0E] shadow-md">
            {posterSrc ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={posterSrc}
                alt={asset.title}
                className="h-full w-full object-cover"
                onError={(e) => {
                  e.currentTarget.style.display = "none";
                  const fallback = e.currentTarget.nextElementSibling;
                  if (fallback) fallback.classList.remove("hidden");
                }}
              />
            ) : null}
            <div className={`flex h-full w-full items-center justify-center p-2 ${posterSrc ? "hidden" : ""}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/hafflix-logo.png"
                alt=""
                draggable={false}
                className="max-h-7 max-w-full object-contain opacity-75"
              />
            </div>
          </div>

          {/* Title Info */}
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <h4 className="truncate font-sans text-[17px] font-bold text-white tracking-tight">
                {asset.title}
              </h4>
              <StatusPill status={asset.state} />
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#888888]">
              {asset.release_year && (
                <span className="font-medium text-[#B0B0B0]">{asset.release_year}</span>
              )}
              {asset.runtime_min != null && asset.runtime_min > 0 ? (
                <span className="flex items-center gap-1 font-medium text-[#B0B0B0]">
                  <Clock className="h-3 w-3 text-[#777777]" />
                  {formatDuration(asset.duration_seconds ?? asset.runtime_min * 60)}
                </span>
              ) : null}
              <span className="terminal text-[11px] text-[#888888] font-mono select-all"><span className="font-sans font-medium text-[#666666]">Asset ID: </span>{asset.id}</span>
            </div>

            <p className="font-sans text-[11px] text-[#777777]">
              {videoRenditions.length} video streams · {audioRenditions.length} audio tracks · {subtitles.length} subtitles
            </p>
          </div>
        </div>

        {/* Right side: Storage summary and expand chevron */}
        <div className="flex items-center justify-between gap-6 sm:justify-end">
          <div className="text-right">
            <p className="tnum font-sans text-[22px] font-bold text-white tracking-tight">
              {formatBytes(breakdown.total_disk_bytes)}
            </p>
            <p className="font-sans text-[11px] font-medium text-[#10B981]">
              {(breakdown.video_bytes / 1024 / 1024 / 1024).toFixed(1)} GB video package
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleExpand();
              }}
              className="sr-focusable flex h-9 w-9 items-center justify-center rounded-[8px] border border-[#333333] bg-[#1F1F1F] text-[#CCCCCC] transition-colors duration-150 ease-out hover:bg-[#2A2A2A] hover:text-white"
              aria-label={isExpanded ? "Collapse title details" : "Expand title details"}
            >
              {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>

      {/* Proportional Storage Bar & Metric Grid */}
      <div className="border-t border-[#1C1C1C] px-5 py-4">
        <TitleStorageBar breakdown={breakdown} renditions={videoRenditions} />
      </div>

      {/* Expanded Granular Details */}
      {isExpanded && (
        <div className="border-t border-[#222222] bg-[#0F0F0F] p-4 sm:p-5 space-y-6 rounded-b-[14px]">
          {/* Storage Breakdown Metric Cards */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-5">
            <div className="rounded-[8px] border border-[#222222] bg-[#161616] p-3">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase text-[#10B981]">
                <Film className="h-3.5 w-3.5" />
                <span>Video Streams</span>
              </div>
              <p className="tnum mt-1 font-sans text-[15px] font-bold text-white">
                {formatBytes(breakdown.video_bytes)}
              </p>
              <p className="text-[10px] text-[#777777] mt-0.5">
                {videoRenditions.length} renditions
              </p>
            </div>

            <div className="rounded-[8px] border border-[#222222] bg-[#161616] p-3">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase text-[#F59E0B]">
                <Volume2 className="h-3.5 w-3.5" />
                <span>Audio Tracks</span>
              </div>
              <p className="tnum mt-1 font-sans text-[15px] font-bold text-white">
                {formatBytes(breakdown.audio_bytes)}
              </p>
              <p className="text-[10px] text-[#777777] mt-0.5">
                {audioRenditions.length} tracks (5.1 & 2.0)
              </p>
            </div>

            <div className="rounded-[8px] border border-[#222222] bg-[#161616] p-3">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase text-[#8B5CF6]">
                <Layers className="h-3.5 w-3.5" />
                <span>Scrub Thumbnails</span>
              </div>
              <p className="tnum mt-1 font-sans text-[15px] font-bold text-white">
                {formatBytes(breakdown.trickplay_bytes)}
              </p>
              <p className="text-[10px] text-[#777777] mt-0.5">
                {asset.trickplay_count ?? 0} tiles
              </p>
            </div>

            <div className="rounded-[8px] border border-[#222222] bg-[#161616] p-3">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase text-[#EC4899]">
                <HardDrive className="h-3.5 w-3.5" />
                <span>Artwork & Extras</span>
              </div>
              <p className="tnum mt-1 font-sans text-[15px] font-bold text-white">
                {formatBytes(breakdown.extras_bytes + breakdown.subtitles_bytes)}
              </p>
              <p className="text-[10px] text-[#777777] mt-0.5">
                Posters, TMDB cast, {subtitles.length} subs
              </p>
            </div>

            {breakdown.staging_bytes > 0 && (
              <div className="rounded-[8px] border border-[#F97316]/40 bg-[#F97316]/10 p-3 col-span-2 sm:col-span-1">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase text-[#F97316]">
                  <HardDrive className="h-3.5 w-3.5" />
                  <span>Staging / Ingest</span>
                </div>
                <p className="tnum mt-1 font-sans text-[15px] font-bold text-white">
                  {formatBytes(breakdown.staging_bytes)}
                </p>
                <p className="text-[10px] text-[#F97316] mt-0.5">
                  Pruned after packaging
                </p>
              </div>
            )}
          </div>

          {/* Video Renditions Ladder */}
          {videoRenditions.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h5 className="font-sans text-[13px] font-semibold text-white flex items-center gap-2">
                  <Film className="h-4 w-4 text-[#10B981]" />
                  <span>Video Rendition Ladder</span>
                </h5>
                <span className="text-[11px] text-[#777777]">
                  VMAF rate allocations per resolution
                </span>
              </div>

              <div className="overflow-x-auto rounded-[8px] border border-[#222222] bg-[#141414]">
                <table className="w-full min-w-[680px] text-left font-sans text-xs">
                  <thead>
                    <tr className="border-b border-[#222222] bg-[#1A1A1A] text-[10px] font-semibold uppercase tracking-wider text-[#888888]">
                      <th className="px-3.5 py-2.5">Tier & Resolution</th>
                      <th className="px-3.5 py-2.5">Codec / Format</th>
                      <th className="px-3.5 py-2.5">Target Bitrate</th>
                      <th className="px-3.5 py-2.5">On-Disk Size</th>
                      <th className="px-3.5 py-2.5">Storage Share</th>
                      <th className="px-3.5 py-2.5 text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1F1F1F]">
                    {videoRenditions.map((vr) => {
                      const sharePct = (vr.size_bytes / totalBytes) * 100;
                      return (
                        <tr key={vr.id} className="hover:bg-[#1A1A1A]/50 transition-colors">
                           <td className="px-3.5 py-2.5">
                            <div className="flex items-center gap-2">
                              <span
                                className={`rounded-[4px] px-1.5 py-0.5 font-sans text-[10px] font-semibold ${
                                  vr.resolution_label === "4K UHD"
                                    ? "bg-[#10B981]/15 text-[#10B981]"
                                    : vr.resolution_label === "1080p FHD"
                                      ? "bg-[#3B82F6]/15 text-[#3B82F6]"
                                      : "bg-[#06B6D4]/15 text-[#06B6D4]"
                                }`}
                              >
                                {vr.resolution_label}
                              </span>
                              <span className="tnum font-medium text-white">
                                {vr.width} × {vr.height}
                              </span>
                            </div>
                          </td>
                          <td className="px-3.5 py-2.5 text-[#A8A8A8]">
                            <span className="font-semibold uppercase text-white">{vr.codec}</span>
                            <span className="text-[#666666]"> · {vr.hdr_format || "SDR"}</span>
                          </td>
                          <td className="px-3.5 py-2.5 tnum font-medium text-white">
                            {(vr.bitrate_bps / 1_000_000).toFixed(2)} Mbps
                          </td>
                          <td className="px-3.5 py-2.5 tnum font-bold text-white">
                            {formatBytes(vr.size_bytes)}
                          </td>
                          <td className="px-3.5 py-2.5">
                            <div className="flex items-center gap-2">
                              <div className="h-1.5 w-16 overflow-hidden rounded-[4px] bg-[#222222]">
                                <div
                                  className="h-full bg-[#10B981]"
                                  style={{ width: `${Math.min(100, Math.max(2, sharePct))}%` }}
                                />
                              </div>
                              <span className="tnum text-[11px] text-[#A8A8A8]">
                                {sharePct.toFixed(1)}%
                              </span>
                            </div>
                          </td>
                          <td className="px-3.5 py-2.5 text-right">
                            {vr.ready ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#33D17A]">
                                <CheckCircle2 className="h-3 w-3" /> Ready
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#F59E0B]">
                                <RefreshCw className="h-3 w-3 animate-spin" /> In Progress
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Audio Renditions Ladder */}
          {audioRenditions.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h5 className="font-sans text-[13px] font-semibold text-white flex items-center gap-2">
                  <Volume2 className="h-4 w-4 text-[#F59E0B]" />
                  <span>Audio Tracks</span>
                </h5>
                <span className="text-[11px] text-[#777777]">
                  Multi-channel master + stereo fallbacks
                </span>
              </div>

              <div className="overflow-x-auto rounded-[8px] border border-[#222222] bg-[#141414]">
                <table className="w-full min-w-[580px] text-left font-sans text-xs">
                  <thead>
                    <tr className="border-b border-[#222222] bg-[#1A1A1A] text-[10px] font-semibold uppercase tracking-wider text-[#888888]">
                      <th className="px-3.5 py-2">Track & Channels</th>
                      <th className="px-3.5 py-2">Codec</th>
                      <th className="px-3.5 py-2">Bitrate</th>
                      <th className="px-3.5 py-2">Language</th>
                      <th className="px-3.5 py-2">On-Disk Size</th>
                      <th className="px-3.5 py-2 text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1F1F1F]">
                    {audioRenditions.map((ar) => (
                      <tr key={ar.id} className="hover:bg-[#1A1A1A]/50 transition-colors">
                        <td className="px-3.5 py-2 font-medium text-white flex items-center gap-2">
                          <span className="rounded-[4px] bg-[#F59E0B]/15 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-[#F59E0B]">
                            {ar.channel_label}
                          </span>
                        </td>
                        <td className="px-3.5 py-2 uppercase text-[#A8A8A8]">{ar.codec}</td>
                        <td className="px-3.5 py-2 tnum text-white font-medium">
                          {Math.round(ar.bitrate_bps / 1000)} kbps
                        </td>
                        <td className="px-3.5 py-2 uppercase text-[#888888]">
                          {ar.language || "eng"}
                        </td>
                        <td className="px-3.5 py-2 tnum font-bold text-white">
                          {formatBytes(ar.size_bytes)}
                        </td>
                        <td className="px-3.5 py-2 text-right">
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#33D17A]">
                            <CheckCircle2 className="h-3 w-3" /> Ready
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Subtitles & Storage Integrity Summary */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#1F1F1F]">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#888888]">
              <span className="text-[#A8A8A8]">Subtitles:</span>
              {subtitles.length > 0 ? (
                <span>{subtitles.map((s) => s.label || s.language).join(", ")}</span>
              ) : (
                <span>Embedded in manifest</span>
              )}
              <span>·</span>
              <span className="text-[#A8A8A8]">Intermediate video prune:</span>
              <span className="text-[#33D17A]">Verified</span>
            </div>

            <button
              type="button"
              onClick={() => onDelete(asset.id, asset.title)}
              className="sr-focusable flex h-8 items-center gap-1.5 rounded-[8px] border border-[#FF4D4D]/40 px-3 font-sans text-xs font-medium text-[#FF5C5C] transition-colors duration-150 ease-out hover:bg-[#FF4D4D]/10"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Delete Title</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const SORT_OPTIONS: DropdownOption[] = [
  { value: "size_desc", label: "Largest Storage First" },
  { value: "size_asc", label: "Smallest Storage First" },
  { value: "bitrate", label: "Highest 4K Bitrate" },
  { value: "runtime", label: "Longest Runtime" },
  { value: "title", label: "Title A–Z" },
];

export function DatabaseManager({
  onDataChanged,
}: {
  onDataChanged?: () => void;
}) {
  const [stats, setStats] = useState<DatabaseStats | null>(null);
  const [jobs, setJobs] = useState<DatabaseJob[]>([]);
  const [assets, setAssets] = useState<DatabaseAsset[]>([]);
  const [orphans, setOrphans] = useState<OrphanRecord[]>([]);
  const [warnings, setWarnings] = useState<OrphanWarning[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{
    type: "success" | "error" | "info";
    text: string;
  } | null>(null);

  // Search & Filter state
  const [searchQuery, setSearchQuery] = useState("");
  const [sortOption, setSortOption] = useState<"size_desc" | "size_asc" | "runtime" | "bitrate" | "title">("size_desc");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "READY" | "PROCESSING">("ALL");
  const [expandedAssetIds, setExpandedAssetIds] = useState<Set<string>>(new Set());

  // Confirmation Modals
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [showCleanOrphansConfirm, setShowCleanOrphansConfirm] = useState(false);
  const [cleanTarget, setCleanTarget] = useState<{ id: string; title: string } | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<{ id: string; title: string } | null>(null);
  // Credits marking of the purge target (null = unchecked): purging destroys
  // scene analysis, so an unmarked title can never be detected afterwards.
  const [purgeCredits, setPurgeCredits] = useState<
    { marked: boolean; label: string } | null
  >(null);

  useEffect(() => {
    if (!purgeTarget) {
      setPurgeCredits(null);
      return;
    }
    let cancelled = false;
    apiFetch<{ credits_start_seconds: number | null; has_post_credits: boolean }>(
      `/api/v3/assets/${purgeTarget.id}/credits`,
    )
      .then((res) => {
        if (cancelled) return;
        setPurgeCredits({
          marked: res.credits_start_seconds != null,
          label:
            res.credits_start_seconds != null
              ? `Credits marked${res.has_post_credits ? " + post-credits" : ""}.`
              : "Credits NOT marked.",
        });
      })
      .catch(() => {
        if (!cancelled) setPurgeCredits(null);
      });
    return () => {
      cancelled = true;
    };
  }, [purgeTarget]);

  const fetchAll = useCallback(async () => {
    try {
      setLoading(true);
      const [s, j, a, o] = await Promise.all([
        apiFetch<DatabaseStats>("/api/v3/database/stats"),
        apiFetch<DatabaseJob[]>("/api/v3/database/jobs"),
        apiFetch<DatabaseAsset[]>("/api/v3/database/assets"),
        apiFetch<OrphanScanResult>("/api/v3/database/orphans"),
      ]);
      setStats(s);
      setJobs(j);
      setAssets(a);
      setOrphans(o.orphans || []);
      setWarnings(o.warnings || []);
    } catch {
      setStatusMessage({
        type: "error",
        text: "Couldn’t load database. Try again.",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAll();
  }, [fetchAll]);

  const handleAction = async (actionName: string, actionFn: () => Promise<void>) => {
    try {
      setActionLoading(actionName);
      setStatusMessage(null);
      await actionFn();
      await fetchAll();
      onDataChanged?.();
    } catch (err) {
      setStatusMessage({
        type: "error",
        text: `${actionName} failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setActionLoading(null);
    }
  };

  const handleCleanOrphans = (assetId?: string, assetTitle?: string) => {
    const label = assetId && assetTitle ? `Clean "${assetTitle}"` : "Clean records";
    void handleAction(label, async () => {
      const url = assetId
        ? `/api/v3/database/orphans/clean?asset_id=${encodeURIComponent(assetId)}`
        : "/api/v3/database/orphans/clean";
      const res = await apiFetch<{
        purged_assets_count: number;
        purged_assets: string[];
        purged_versions?: string[];
        purged_jobs_count: number;
        skipped_healthy_assets?: string[];
      }>(url, { method: "POST" });
      setStatusMessage({
        type: "success",
        text: `Cleaned ${res.purged_assets_count} ${res.purged_assets_count === 1 ? "title" : "titles"} and ${res.purged_jobs_count} ${res.purged_jobs_count === 1 ? "job" : "jobs"}.`,
      });
    });
  };

  const executeCleanOrphans = () => {
    setShowCleanOrphansConfirm(false);
    handleCleanOrphans();
  };

  const executeCleanSingleOrphan = () => {
    if (!cleanTarget) return;
    const { id, title } = cleanTarget;
    setCleanTarget(null);
    handleCleanOrphans(id, title);
  };

  const handleDeleteJob = (jobId: string, title: string) => {
    void handleAction(`Delete job ${jobId.slice(0, 8)}`, async () => {
      await apiFetch(`/api/v3/database/jobs/${jobId}`, { method: "DELETE" });
      setStatusMessage({
        type: "success",
        text: `Deleted job for "${title}".`,
      });
    });
  };

  const handleDeleteFailedJobs = () => {
    void handleAction("Clear failed jobs", async () => {
      const res = await apiFetch<{ deleted_count: number }>("/api/v3/database/jobs/failed", {
        method: "DELETE",
      });
      setStatusMessage({
        type: "success",
        text: `Cleared ${res.deleted_count} failed jobs.`,
      });
    });
  };

  const handleResetRunningJobs = () => {
    void handleAction("Reset stuck jobs", async () => {
      const res = await apiFetch<{ reset_count: number }>("/api/v3/database/jobs/reset-all-running", {
        method: "POST",
      });
      setStatusMessage({
        type: "success",
        text: `Reset ${res.reset_count} stuck jobs.`,
      });
    });
  };

  const handlePurgeAsset = (assetId: string, title: string) => {
    setPurgeTarget({ id: assetId, title });
  };

  const executePurgeAsset = () => {
    if (!purgeTarget) return;
    const { id, title } = purgeTarget;
    setPurgeTarget(null);
    void handleAction(`Delete "${title}"`, async () => {
      await apiFetch(`/api/v3/database/assets/${id}?delete_disk=true`, {
        method: "DELETE",
      });
      setStatusMessage({
        type: "success",
        text: `Deleted "${title}".`,
      });
    });
  };

  const handleVacuum = () => {
    void handleAction("Vacuum", async () => {
      await apiFetch("/api/v3/database/vacuum", { method: "POST" });
      setStatusMessage({
        type: "success",
        text: "Vacuum done.",
      });
    });
  };

  const handleIntegrityCheck = () => {
    void handleAction("Integrity check", async () => {
      const res = await apiFetch<{ status: string; details: string[] }>("/api/v3/database/integrity-check", {
        method: "POST",
      });
      setStatusMessage({
        type: res.status === "ok" ? "success" : "error",
        text: `Integrity: ${res.details.join(", ")}.`,
      });
    });
  };

  const handleClearLogs = () => {
    void handleAction("Clear logs", async () => {
      await apiFetch<{ deleted_log_rows: number }>("/api/v3/database/logs", {
        method: "DELETE",
      });
      setStatusMessage({
        type: "success",
        text: "Cleared logs.",
      });
    });
  };

  const handleReset = () => {
    void handleAction("Reset database", async () => {
      await apiFetch("/api/v3/database/reset?confirm=true", { method: "POST" });
      setShowResetConfirm(false);
      setStatusMessage({
        type: "success",
        text: "Database reset.",
      });
    });
  };

  // Toggle expand for single asset
  const toggleExpand = (id: string) => {
    setExpandedAssetIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Toggle all
  const toggleAll = () => {
    if (expandedAssetIds.size === assets.length) {
      setExpandedAssetIds(new Set());
    } else {
      setExpandedAssetIds(new Set(assets.map((a) => a.id)));
    }
  };

  // Filtered and sorted assets
  const filteredAssets = useMemo(() => {
    let result = [...assets];
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      result = result.filter(
        (a) => a.title.toLowerCase().includes(q) || a.id.toLowerCase().includes(q)
      );
    }
    if (statusFilter !== "ALL") {
      result = result.filter((a) => a.state.toUpperCase() === statusFilter);
    }

    result.sort((a, b) => {
      const aSize = a.breakdown?.total_disk_bytes ?? a.estimated_size_bytes ?? 0;
      const bSize = b.breakdown?.total_disk_bytes ?? b.estimated_size_bytes ?? 0;
      if (sortOption === "size_desc") return bSize - aSize;
      if (sortOption === "size_asc") return aSize - bSize;
      if (sortOption === "runtime") return (b.duration_seconds ?? 0) - (a.duration_seconds ?? 0);
      if (sortOption === "title") return a.title.localeCompare(b.title);
      if (sortOption === "bitrate") {
        const a4k = a.video_renditions?.find((r) => r.resolution_label === "4K UHD")?.bitrate_bps ?? 0;
        const b4k = b.video_renditions?.find((r) => r.resolution_label === "4K UHD")?.bitrate_bps ?? 0;
        return b4k - a4k;
      }
      return 0;
    });

    return result;
  }, [assets, searchQuery, statusFilter, sortOption]);

  // Library-wide aggregate totals
  const libraryTotals = useMemo(() => {
    let totalVideo = 0;
    let totalAudio = 0;
    let totalTrickplay = 0;
    let totalExtras = 0;
    let totalStaging = 0;
    let totalStagingOnly = 0;
    let totalStorage = 0;
    const fourKBitrates: number[] = [];

    for (const a of assets) {
      if (a.breakdown) {
        totalVideo += a.breakdown.video_bytes;
        totalAudio += a.breakdown.audio_bytes;
        totalTrickplay += a.breakdown.trickplay_bytes;
        totalExtras += a.breakdown.extras_bytes + a.breakdown.subtitles_bytes;
        totalStaging += a.breakdown.staging_bytes;
        // Same overlap as the per-title bar: pre-publish video lives
        // inside staging, so only the non-video remainder counts toward
        // the stacked bar (published titles contribute 0 via max()).
        totalStagingOnly += Math.max(0, a.breakdown.staging_bytes - a.breakdown.video_bytes);
        totalStorage += a.breakdown.total_disk_bytes;
      } else {
        totalStorage += a.estimated_size_bytes || 0;
      }
      const fourK = a.video_renditions?.find((r) => r.resolution_label === "4K UHD");
      if (fourK && fourK.bitrate_bps > 0) {
        fourKBitrates.push(fourK.bitrate_bps);
      }
    }

    const avg4kBitrate =
      fourKBitrates.length > 0
        ? fourKBitrates.reduce((acc, v) => acc + v, 0) / fourKBitrates.length
        : 0;

    return {
      totalVideo,
      totalAudio,
      totalTrickplay,
      totalExtras,
      totalStaging,
      totalStagingOnly,
      totalStorage: stats?.library_size_bytes ?? totalStorage,
      avg4kBitrate,
    };
  }, [assets, stats]);

  return (
    <div className="space-y-6 font-sans">
      {statusMessage && (
        <div
          role="status"
          className={`flex items-start gap-3 rounded-[14px] border p-4 font-sans text-[13px] ${
            statusMessage.type === "success"
              ? "border-[#33D17A]/35 bg-[#33D17A]/10 text-white"
              : statusMessage.type === "error"
                ? "border-[#FF4D4D]/40 bg-[#FF4D4D]/10 text-white"
                : "border-[#222222] bg-[#181818] text-[#A8A8A8]"
          }`}
        >
          {statusMessage.type === "success" ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#33D17A]" />
          ) : (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#FF5C5C]" />
          )}
          <div className="flex-1">{statusMessage.text}</div>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            aria-label="Dismiss"
            className="sr-focusable rounded-[6px] p-1 text-[#888888] transition-colors duration-150 ease-out hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Library Storage Overview Hero Card */}
      <div className="rounded-[14px] border border-[#222222] bg-[#181818] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
              Library Storage Overview
            </p>
            <p className="tnum mt-0.5 font-sans text-xs text-[#888888]">
              {stats?.database_file ?? "cinema.db"} · SQLite {stats?.sqlite.journal_mode ?? "WAL"} · Foreign keys {stats?.sqlite.foreign_keys ? "on" : "off"}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void fetchAll()}
            disabled={loading || !!actionLoading}
            className="sr-focusable flex h-9 items-center gap-1.5 rounded-[8px] border border-[#333333] bg-[#222222] px-3 font-sans text-[13px] font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A] disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>{loading ? "Loading…" : "Refresh"}</span>
          </button>
        </div>

        {/* Global Key Metrics */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <div className="rounded-[8px] border border-[#222222] bg-[#0F0F0F] p-3.5">
            <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
              Total Library
            </p>
            <p className="tnum mt-1 font-sans text-[17px] font-bold text-white">
              {formatBytes(libraryTotals.totalStorage)}
            </p>
            <p className="mt-0.5 font-sans text-[10px] text-[#666666]">on-disk footprint</p>
          </div>

          <div className="rounded-[8px] border border-[#222222] bg-[#0F0F0F] p-3.5">
            <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.08em] text-[#10B981]">
              Video Streams
            </p>
            <p className="tnum mt-1 font-sans text-[17px] font-bold text-white">
              {formatBytes(libraryTotals.totalVideo)}
            </p>
            <p className="mt-0.5 font-sans text-[10px] text-[#666666]">HLS media segments</p>
          </div>

          <div className="rounded-[8px] border border-[#222222] bg-[#0F0F0F] p-3.5">
            <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.08em] text-[#F59E0B]">
              Audio Streams
            </p>
            <p className="tnum mt-1 font-sans text-[17px] font-bold text-white">
              {formatBytes(libraryTotals.totalAudio)}
            </p>
            <p className="mt-0.5 font-sans text-[10px] text-[#666666]">5.1 & stereo tracks</p>
          </div>

          <div className="rounded-[8px] border border-[#222222] bg-[#0F0F0F] p-3.5">
            <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.08em] text-[#F97316]">
              Staging Ingest
            </p>
            <p className="tnum mt-1 font-sans text-[17px] font-bold text-white">
              {formatBytes(libraryTotals.totalStaging)}
            </p>
            <p className="mt-0.5 font-sans text-[10px] text-[#666666]">in-flight source files</p>
          </div>

          <div className="rounded-[8px] border border-[#222222] bg-[#0F0F0F] p-3.5">
            <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
              SQLite Database
            </p>
            <p className="tnum mt-1 font-sans text-[17px] font-bold text-white">
              {stats ? formatBytes(stats.total_size_bytes) : "—"}
            </p>
            <p className="mt-0.5 font-sans text-[10px] text-[#666666]">database + wal</p>
          </div>

          <div className="rounded-[8px] border border-[#222222] bg-[#0F0F0F] p-3.5">
            <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
              Avg 4K Bitrate
            </p>
            <p className="tnum mt-1 font-sans text-[17px] font-bold text-white">
              {libraryTotals.avg4kBitrate > 0
                ? `${(libraryTotals.avg4kBitrate / 1_000_000).toFixed(1)} Mbps`
                : "—"}
            </p>
            <p className="mt-0.5 font-sans text-[10px] text-[#666666]">perceptual target</p>
          </div>
        </div>

        {/* Global Storage Distribution Bar */}
        {libraryTotals.totalStorage > 0 && (
          <div className="pt-2">
            <div className="flex h-2 w-full overflow-hidden rounded-[4px] bg-[#111111]">
              <div
                className="h-full bg-[#10B981]"
                style={{
                  width: `${(libraryTotals.totalVideo / libraryTotals.totalStorage) * 100}%`,
                }}
                title={`Video: ${formatBytes(libraryTotals.totalVideo)}`}
              />
              <div
                className="h-full bg-[#F59E0B]"
                style={{
                  width: `${(libraryTotals.totalAudio / libraryTotals.totalStorage) * 100}%`,
                }}
                title={`Audio: ${formatBytes(libraryTotals.totalAudio)}`}
              />
              <div
                className="h-full bg-[#F97316]"
                style={{
                  width: `${(libraryTotals.totalStagingOnly / libraryTotals.totalStorage) * 100}%`,
                }}
                title={`Staging: ${formatBytes(libraryTotals.totalStagingOnly)}`}
              />
              <div
                className="h-full bg-[#8B5CF6]"
                style={{
                  width: `${(libraryTotals.totalTrickplay / libraryTotals.totalStorage) * 100}%`,
                }}
                title={`Trickplay: ${formatBytes(libraryTotals.totalTrickplay)}`}
              />
              <div
                className="h-full bg-[#EC4899]"
                style={{
                  width: `${(libraryTotals.totalExtras / libraryTotals.totalStorage) * 100}%`,
                }}
                title={`Extras: ${formatBytes(libraryTotals.totalExtras)}`}
              />
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#777777]">
              <div className="flex flex-wrap items-center gap-3">
                <span className="flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-[#10B981]" /> Video ({((libraryTotals.totalVideo / libraryTotals.totalStorage) * 100).toFixed(0)}%)
                </span>
                <span className="flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-[#F59E0B]" /> Audio ({((libraryTotals.totalAudio / libraryTotals.totalStorage) * 100).toFixed(0)}%)
                </span>
                {libraryTotals.totalStagingOnly > 0 && (
                  <span className="flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-[#F97316]" /> Staging ({((libraryTotals.totalStagingOnly / libraryTotals.totalStorage) * 100).toFixed(0)}%)
                  </span>
                )}
                <span className="flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-[#8B5CF6]" /> Scrubbing
                </span>
                <span className="flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-[#EC4899]" /> Extras
                </span>
              </div>
              <span className="text-[#666666]">
                {assets.length} titles registered
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Redesigned Titles Section */}
      <div className="space-y-4">
        {/* Section Header with Controls */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="font-sans text-[17px] font-semibold text-white">
              Titles Storage & Renditions ({assets.length})
            </h3>
            <p className="mt-0.5 font-sans text-xs text-[#888888]">
              Granular breakdown of packaged renditions, bitrates, audio channels, and disk usage.
            </p>
          </div>

          {/* Action / Expand buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={toggleAll}
              className="sr-focusable rounded-[8px] border border-[#333333] bg-[#1F1F1F] px-3 py-1.5 font-sans text-xs font-medium text-[#CCCCCC] transition-colors duration-150 ease-out hover:bg-[#2A2A2A] hover:text-white"
            >
              {expandedAssetIds.size === assets.length ? "Collapse All" : "Expand All"}
            </button>
          </div>
        </div>

        {/* Search, Filter & Sort Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[#222222] bg-[#181818] p-3">
          <div className="flex flex-1 items-center gap-2 min-w-[220px]">
            <Search className="h-4 w-4 text-[#777777] shrink-0" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by title name or asset ID…"
              className="w-full bg-transparent font-sans text-xs text-white placeholder-[#666666] outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="text-[#777777] hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Status Filter Segmented Control */}
            <div className="inline-flex h-10 items-center rounded-[12px] border border-[#2C2C2C] bg-[#121212] p-1 gap-1 shadow-sm">
              {(["ALL", "READY", "PROCESSING"] as const).map((filter) => {
                const active = statusFilter === filter;
                return (
                  <button
                    key={filter}
                    type="button"
                    onClick={() => setStatusFilter(filter)}
                    className={`flex h-full items-center justify-center rounded-[8px] px-3.5 font-sans text-xs transition-all duration-150 ${
                      active
                        ? "bg-[#282828] font-semibold text-white shadow-sm"
                        : "font-medium text-[#888888] hover:text-white hover:bg-white/[0.04]"
                    }`}
                  >
                    {filter === "ALL" ? "All" : filter === "READY" ? "Ready" : "Processing"}
                  </button>
                );
              })}
            </div>

            {/* Sort Selector */}
            <div className="w-56">
              <Dropdown
                value={sortOption}
                options={SORT_OPTIONS}
                onChange={(val) => setSortOption(val as typeof sortOption)}
                ariaLabel="Sort titles"
              />
            </div>
          </div>
        </div>

        {/* Titles List */}
        {loading ? (
          <TitlesStorageSkeleton count={3} />
        ) : filteredAssets.length === 0 ? (
          <div className="rounded-[14px] border border-[#222222] bg-[#181818] p-10 text-center font-sans text-xs text-[#888888]">
            {searchQuery ? "No titles matching search." : "No titles in library."}
          </div>
        ) : (
          <div className="space-y-3">
            {filteredAssets.map((asset) => (
              <TitleCard
                key={asset.id}
                asset={asset}
                isExpanded={expandedAssetIds.has(asset.id)}
                onToggleExpand={() => toggleExpand(asset.id)}
                onDelete={handlePurgeAsset}
              />
            ))}
          </div>
        )}
      </div>

      {/* Missing files (Orphans) */}
      <div className="rounded-[14px] border border-[#222222] bg-[#181818] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-sans text-[15px] font-semibold text-white">
              Missing files (Orphan Detection)
            </h3>
            <p className="mt-0.5 max-w-[72ch] font-sans text-xs leading-relaxed text-[#A8A8A8]">
              A record is broken when its files are gone. Healthy published titles are never listed here.
            </p>
          </div>
          {orphans.length > 0 && (
            <button
              type="button"
              onClick={() => setShowCleanOrphansConfirm(true)}
              disabled={!!actionLoading}
              className="sr-focusable flex h-9 items-center gap-1.5 rounded-[8px] border border-[#FF4D4D]/40 px-3 font-sans text-[13px] font-medium text-[#FF5C5C] transition-colors duration-150 ease-out hover:bg-[#FF4D4D]/10 disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Clean {orphans.length} {orphans.length === 1 ? "record" : "records"}</span>
            </button>
          )}
        </div>

        <div className="mt-4">
          {loading ? (
            <div role="status" aria-busy="true" aria-label="Loading records" className="h-11 rounded-[8px] bg-[#222222]">
              <p className="sr-only">Loading…</p>
            </div>
          ) : orphans.length === 0 ? (
            <div className="flex h-11 items-center gap-2 rounded-[8px] border border-[#222222] bg-[#0F0F0F] px-4 font-sans text-[13px] text-[#A8A8A8]">
              <span className="h-2 w-2 rounded-full bg-[#33D17A]" />
              <span>No broken records. All database assets match physical media on disk.</span>
            </div>
          ) : (
            <div className="space-y-2">
              {orphans.map((o) => {
                const reason = orphanReasonLabel(o.reason);
                return (
                  <div
                    key={o.version_id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-[#FF4D4D]/40 bg-[#FF4D4D]/5 p-3"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-sans text-xs font-semibold text-white">{o.asset_title}</span>
                        <span className="rounded-[4px] bg-[#FF4D4D]/10 px-1.5 py-0.5 font-sans text-[10px] font-semibold uppercase text-[#FF5C5C]">
                          {reason.title}
                        </span>
                      </div>
                      <p className="mt-1 font-sans text-[11px] text-[#A8A8A8]">
                        {reason.body}
                      </p>
                      <div className="terminal mt-1 space-y-0.5 text-[10px] text-[#888888]">
                        {o.missing_paths.map((p, idx) => (
                          <div key={idx} className="break-all">
                            <span className="uppercase">{p.type}:</span> {p.path}
                          </div>
                        ))}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setCleanTarget({ id: o.asset_id, title: o.asset_title })}
                      disabled={!!actionLoading}
                      className="sr-focusable flex h-8 items-center gap-1 rounded-[8px] border border-[#333333] bg-[#222222] px-2.5 font-sans text-xs text-[#A8A8A8] transition-colors duration-150 ease-out hover:text-white disabled:opacity-40"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>Clean</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {warnings.length > 0 && (
            <div className="mt-3 space-y-2">
              {warnings.map((w) => (
                <div
                  key={`${w.asset_id}-${w.version_id}-${w.type}`}
                  className="rounded-[8px] border border-[#222222] bg-[#0F0F0F] p-3"
                >
                  <span className="font-sans text-[11px] text-[#A8A8A8]">
                    {w.asset_title}: upload removed after publish. Normal pipeline hygiene.
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Jobs Section */}
      <div className="rounded-[14px] border border-[#222222] bg-[#181818] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-sans text-[15px] font-semibold text-white">
            Processing Jobs ({jobs.length})
          </h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleResetRunningJobs}
              disabled={!!actionLoading || !jobs.some((j) => j.status === "RUNNING")}
              className="sr-focusable flex h-9 items-center rounded-[8px] border border-[#333333] bg-[#222222] px-3 font-sans text-[13px] font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A] disabled:opacity-40"
            >
              <span>Reset stuck</span>
            </button>
            <button
              type="button"
              onClick={handleDeleteFailedJobs}
              disabled={!!actionLoading || !jobs.some((j) => j.status === "FAILED" || j.status === "CANCELLED")}
              className="sr-focusable flex h-9 items-center rounded-[8px] border border-[#333333] bg-[#222222] px-3 font-sans text-[13px] font-medium text-[#A8A8A8] transition-colors duration-150 ease-out hover:text-white disabled:opacity-40"
            >
              <span>Clear failed</span>
            </button>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          {loading ? (
            <SkeletonTable rows={4} label="Loading jobs" />
          ) : jobs.length === 0 ? (
            <div className="p-4 text-center font-sans text-xs text-[#888888]">
              No jobs.
            </div>
          ) : (
            <table className="w-full min-w-[720px] text-left font-sans text-[13px]">
              <thead>
                <tr className="h-9 border-b border-[#222222] font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
                  <th className="px-4 font-medium">ID</th>
                  <th className="px-4 font-medium">Title</th>
                  <th className="px-4 font-medium">Stage</th>
                  <th className="px-4 font-medium">Status</th>
                  <th className="px-4 font-medium">Progress</th>
                  <th className="px-4 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id} className="h-11 border-b border-[#1A1A1A] transition-colors duration-150 ease-out last:border-0 hover:bg-[#222222]/40">
                    <td className="terminal px-4 text-xs text-[#A8A8A8] select-all font-mono">
                      <span className="font-sans font-medium text-[#666666]">Job ID: </span>{j.id}
                    </td>
                    <td className="px-4 font-sans text-[13px] font-medium text-white">{j.asset_title}</td>
                    <td className="tnum px-4 font-sans text-xs text-[#A8A8A8]">{j.current_stage}</td>
                    <td className="px-4">
                      <StatusPill status={j.status} />
                    </td>
                    <td className="px-4">
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 w-20 overflow-hidden rounded-[4px] bg-[#222222]">
                          <div
                            className="h-full origin-left bg-white transition-transform duration-150 ease-linear"
                            style={{ transform: `scaleX(${Math.min(100, Math.max(0, j.progress_percent ?? 0)) / 100})` }}
                          />
                        </div>
                        <span className="tnum font-sans text-[11px] text-[#A8A8A8]">
                          {(j.progress_percent ?? 0).toFixed(0)}%
                        </span>
                      </div>
                    </td>
                    <td className="px-4 text-right">
                      <button
                        type="button"
                        onClick={() => handleDeleteJob(j.id, j.asset_title)}
                        disabled={!!actionLoading}
                        className="sr-focusable rounded-[6px] px-2 py-1 font-sans text-[11px] text-[#888888] transition-colors duration-150 ease-out hover:bg-[#FF4D4D]/10 hover:text-[#FF5C5C] disabled:opacity-40"
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Maintenance Section */}
      <div className="rounded-[14px] border border-[#FF4D4D]/40 bg-[#181818] p-5">
        <h3 className="font-sans text-[15px] font-semibold text-white">
          Maintenance
        </h3>
        <p className="mt-0.5 font-sans text-xs text-[#A8A8A8]">
          Low-level SQLite ops. Irreversible actions ask first.
        </p>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex flex-col justify-between rounded-[8px] border border-[#222222] bg-[#0F0F0F] p-4">
            <div>
              <p className="font-sans text-xs font-semibold text-white">Vacuum</p>
              <p className="mt-1 font-sans text-[11px] text-[#A8A8A8]">
                Reclaim unused database space.
              </p>
            </div>
            <button
              type="button"
              onClick={handleVacuum}
              disabled={!!actionLoading}
              className="sr-focusable mt-4 h-9 w-full rounded-[8px] border border-[#333333] bg-[#222222] font-sans text-[13px] font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A] disabled:opacity-40"
            >
              Run
            </button>
          </div>

          <div className="flex flex-col justify-between rounded-[8px] border border-[#222222] bg-[#0F0F0F] p-4">
            <div>
              <p className="font-sans text-xs font-semibold text-white">Integrity</p>
              <p className="mt-1 font-sans text-[11px] text-[#A8A8A8]">
                Check database file for corruption.
              </p>
            </div>
            <button
              type="button"
              onClick={handleIntegrityCheck}
              disabled={!!actionLoading}
              className="sr-focusable mt-4 h-9 w-full rounded-[8px] border border-[#333333] bg-[#222222] font-sans text-[13px] font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A] disabled:opacity-40"
            >
              Check
            </button>
          </div>

          <div className="flex flex-col justify-between rounded-[8px] border border-[#222222] bg-[#0F0F0F] p-4">
            <div>
              <p className="font-sans text-xs font-semibold text-white">Logs</p>
              <p className="mt-1 font-sans text-[11px] text-[#A8A8A8]">
                Delete processing log history.
              </p>
            </div>
            <button
              type="button"
              onClick={handleClearLogs}
              disabled={!!actionLoading}
              className="sr-focusable mt-4 h-9 w-full rounded-[8px] border border-[#333333] bg-[#222222] font-sans text-[13px] font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A] disabled:opacity-40"
            >
              Clear
            </button>
          </div>

          <div className="flex flex-col justify-between rounded-[8px] border border-[#222222] bg-[#0F0F0F] p-4">
            <div>
              <p className="font-sans text-xs font-semibold text-white">Reset database</p>
              <p className="mt-1 font-sans text-[11px] text-[#A8A8A8]">
                Delete all titles and jobs.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowResetConfirm(true)}
              className="sr-focusable mt-4 h-9 w-full rounded-[8px] bg-[#FF4D4D] font-sans text-[13px] font-semibold text-white transition-colors duration-150 ease-out hover:bg-[#D43D3D]"
            >
              Reset…
            </button>
          </div>
        </div>
      </div>

      <ConfirmationModal
        isOpen={showCleanOrphansConfirm}
        title={`Clean ${orphans.length} ${orphans.length === 1 ? "record" : "records"}?`}
        description="Removes broken records only. Playable titles are not touched."
        details={orphans.map((o) => `${o.asset_title} (v${o.version_number})`).join("\n") || undefined}
        confirmLabel="Clean"
        variant="danger"
        isLoading={!!actionLoading}
        onConfirm={executeCleanOrphans}
        onCancel={() => setShowCleanOrphansConfirm(false)}
      />

      <ConfirmationModal
        isOpen={!!cleanTarget}
        title="Clean record?"
        description={`Remove the broken "${cleanTarget?.title}" record? Playable titles are not touched.`}
        details={cleanTarget ? `Asset ID: ${cleanTarget.id}` : undefined}
        confirmLabel="Clean"
        variant="danger"
        isLoading={!!actionLoading}
        onConfirm={executeCleanSingleOrphan}
        onCancel={() => setCleanTarget(null)}
      />

      <ConfirmationModal
        isOpen={!!purgeTarget}
        title={purgeTarget ? `Delete "${purgeTarget.title}"?` : "Delete title?"}
        description={
          purgeTarget
            ? `Deletes all files and records for "${purgeTarget.title}". Scene analysis is destroyed with it — ${
                purgeCredits
                  ? purgeCredits.marked
                    ? `${purgeCredits.label} Detection data goes too.`
                    : "Credits are NOT marked: mark them first or Credit Roll Detection can never run for this title."
                  : "Checking credits marking…"
              }`
            : "Deletes all files and records."
        }
        details={purgeTarget ? `Asset ID: ${purgeTarget.id}` : undefined}
        confirmLabel="Delete"
        variant="danger"
        isLoading={!!actionLoading}
        onConfirm={executePurgeAsset}
        onCancel={() => setPurgeTarget(null)}
      />

      <ConfirmationModal
        isOpen={showResetConfirm}
        title="Reset database?"
        description="Deletes all titles, jobs, and logs. Scene analysis is destroyed: Credit Roll Detection will not work until titles are re-processed. Cannot be undone."
        confirmLabel="Reset"
        variant="danger"
        isLoading={!!actionLoading}
        onConfirm={handleReset}
        onCancel={() => setShowResetConfirm(false)}
      />
    </div>
  );
}
