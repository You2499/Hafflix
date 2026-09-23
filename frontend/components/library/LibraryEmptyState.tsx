"use client";

import React from "react";
import Link from "next/link";
import { Film, HardDrive, Cpu } from "lucide-react";

export function LibraryEmptyState() {
  return (
    <div className="card-architectural p-8 md:p-14 text-center">
      <div className="mx-auto max-w-2xl">
        <div className="mx-auto mb-6 flex h-14 w-14 items-center justify-center rounded border border-architectural-subtle bg-surface text-text-tertiary">
          <Film className="h-7 w-7" />
        </div>

        <h2 className="text-2xl font-semibold tracking-display text-white">
          Your Cinema Screening Room is Ready
        </h2>
        <p className="mt-3 text-xs sm:text-sm leading-relaxed text-text-secondary">
          No published titles yet. Ingest your high-bitrate master recordings to begin Apple Silicon hardware encoding, convex-hull VMAF optimization, and Dolby Vision preservation.
        </p>

        {/* Action Buttons */}
        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/admin?tab=ingest"
            className="flex items-center gap-2 rounded bg-white px-5 py-2.5 text-xs font-semibold text-obsidian transition-colors hover:bg-zinc-200"
          >
            <HardDrive className="h-4 w-4" />
            <span>Ingest Master Recording</span>
          </Link>

          <Link
            href="/admin?tab=system"
            className="flex items-center gap-2 rounded border border-architectural-subtle bg-surface px-5 py-2.5 text-xs font-medium text-text-secondary transition-colors hover:border-architectural-hover hover:text-white"
          >
            <Cpu className="h-4 w-4 text-text-tertiary" />
            <span>Inspect Hardware Engine</span>
          </Link>
        </div>

        {/* Three Pillars Guarantees */}
        <div className="mt-12 grid grid-cols-1 gap-4 text-left sm:grid-cols-3 border-t border-architectural-subtle pt-8">
          <div className="rounded border border-architectural-subtle bg-surface p-4">
            <div className="font-mono text-xs font-semibold text-white">Source-Faithful</div>
            <p className="mt-1 text-[11px] leading-relaxed text-text-secondary">
              14-rung HEVC & H.264 ladder preserving native colorimetry, dynamic metadata, and uncompressed audio stems.
            </p>
          </div>

          <div className="rounded border border-architectural-subtle bg-surface p-4">
            <div className="font-mono text-xs font-semibold text-white">Convex-Hull VMAF</div>
            <p className="mt-1 text-[11px] leading-relaxed text-text-secondary">
              Perceptual optimization testing candidate bitrates to hit visually lossless VMAF ≥93.0 scores across all cuts.
            </p>
          </div>

          <div className="rounded border border-architectural-subtle bg-surface p-4">
            <div className="font-mono text-xs font-semibold text-white">Zero-Copy Metal</div>
            <p className="mt-1 text-[11px] leading-relaxed text-text-secondary">
              Direct-to-display video presentation plane bypassing compositor overhead for stutter-free 4K playback.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
