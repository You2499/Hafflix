"use client";

import Link from "next/link";
import { Film } from "lucide-react";
import type { LibraryAsset } from "@/types/v3";

function formatDuration(seconds: number | null | undefined): string {
  if (!seconds || seconds <= 0) return "";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function MovieCard({ asset }: { asset: LibraryAsset }) {
  const quality = asset.quality;
  const duration = formatDuration(asset.durationSeconds);

  return (
    <Link
      href={`/watch/${asset.id}`}
      className="group card-architectural flex flex-col overflow-hidden outline-none"
    >
      {/* 2:3 Theatrical Vertical Poster Framing */}
      <div className="relative aspect-[2/3] w-full overflow-hidden bg-surface border-b border-architectural-subtle">
        {asset.posterUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={asset.posterUrl}
            alt={asset.title}
            className="h-full w-full object-cover transition-opacity duration-150"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-text-tertiary">
            <Film className="h-10 w-10" />
          </div>
        )}

        {/* Top Badges Overlay */}
        <div className="absolute top-2 left-2 flex flex-wrap gap-1">
          {quality.dolbyVision && (
            <span className="badge-active rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold">
              DV
            </span>
          )}
          {quality.resolution && (
            <span className="rounded border border-architectural-subtle bg-surface/90 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-text-secondary">
              {quality.resolution}
            </span>
          )}
        </div>
      </div>

      {/* Metadata Footprint */}
      <div className="flex flex-1 flex-col justify-between p-3.5 space-y-2">
        <div>
          <h3 className="truncate font-semibold text-sm text-white group-hover:text-text-primary">
            {asset.title}
          </h3>
          <div className="mt-1 flex items-center gap-2 font-mono text-[11px] text-text-tertiary tabular-nums">
            {duration && <span>{duration}</span>}
            {quality.audioLabel && <span>• {quality.audioLabel}</span>}
          </div>
        </div>

        <div className="border-t border-architectural-subtle pt-2 flex items-center justify-between text-[10px] font-mono text-text-tertiary">
          <span>Dolby Vision Master</span>
          <span className="text-status-completed-light">READY</span>
        </div>
      </div>
    </Link>
  );
}
