"use client";

import React from "react";
import Link from "next/link";
import { Play, Film } from "lucide-react";
import type { LibraryAsset } from "@/types/v3";
import { formatDuration } from "@/lib/formatters";

export function CinematicHero({ asset }: { asset: LibraryAsset }) {
  const quality = asset.quality;
  const durationStr = formatDuration(asset.durationSeconds);

  return (
    <section className="relative w-full border-b border-architectural-subtle bg-surface px-4 py-12 sm:px-6 md:py-16 lg:px-10">
      <div className="mx-auto flex max-w-[1440px] flex-col gap-8 md:flex-row md:items-center md:justify-between">
        <div className="max-w-3xl space-y-4">
          {/* Format Badges */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded border border-architectural-subtle bg-card px-2 py-0.5 font-mono text-[11px] font-semibold text-text-secondary">
              FEATURE FILM
            </span>
            {quality.resolution && (
              <span className="rounded border border-architectural-subtle bg-card px-2 py-0.5 font-mono text-[11px] font-semibold text-white">
                {quality.resolution}
              </span>
            )}
            {quality.dolbyVision ? (
              <span className="rounded border border-status-active-border bg-status-active-bg px-2 py-0.5 font-mono text-[11px] font-semibold text-status-active-light">
                DOLBY VISION
              </span>
            ) : quality.hdr ? (
              <span className="rounded border border-architectural-subtle bg-card px-2 py-0.5 font-mono text-[11px] font-semibold text-text-secondary">
                {quality.hdr}
              </span>
            ) : null}
            {quality.audioLabel && (
              <span className="rounded border border-architectural-subtle bg-card px-2 py-0.5 font-mono text-[11px] font-semibold text-text-secondary">
                {quality.audioLabel}
              </span>
            )}
            {durationStr && (
              <span className="font-mono text-xs text-text-tertiary tabular-nums">
                • {durationStr}
              </span>
            )}
          </div>

          <h1 className="text-3xl sm:text-4xl lg:text-5xl font-semibold tracking-display text-white">
            {asset.title}
          </h1>

          <p className="text-sm leading-relaxed text-text-secondary">
            Mastered with Apple Silicon hardware acceleration, source-faithful color grading, and native multichannel surround sound.
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <Link
              href={`/watch/${asset.id}`}
              className="flex items-center gap-2 rounded bg-white px-6 py-2.5 text-xs font-semibold text-obsidian transition-colors hover:bg-zinc-200"
            >
              <Play className="h-4 w-4 fill-obsidian" />
              <span>Watch Film</span>
            </Link>
          </div>
        </div>

        {/* Poster Frame */}
        {asset.posterUrl ? (
          <div className="hidden md:block w-48 shrink-0 overflow-hidden rounded-card border border-architectural-subtle bg-card shadow-lg aspect-[2/3]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={asset.posterUrl}
              alt={asset.title}
              className="h-full w-full object-cover"
            />
          </div>
        ) : (
          <div className="hidden md:flex h-72 w-48 shrink-0 items-center justify-center rounded-card border border-architectural-subtle bg-card text-text-tertiary aspect-[2/3]">
            <Film className="h-12 w-12" />
          </div>
        )}
      </div>
    </section>
  );
}
