"use client";

import React, { useEffect } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Film, Play, X } from "lucide-react";
import type { LibraryAsset } from "@/types/v3";
import { DialogShell } from "./primitives/DialogShell";
import { hrefForWatch } from "@/lib/watch-handoff";
import { preloadPlaybackSource } from "@/lib/playback-cache";
import { probeTitleBandwidth } from "@/lib/network-probe";

interface TitleDialogProps {
  asset: LibraryAsset | null;
  isOpen: boolean;
  onClose: () => void;
  resumeLabel: string | null;
}

function runtimeLabel(totalSeconds: number | null | undefined): string | null {
  if (totalSeconds == null || !Number.isFinite(totalSeconds) || totalSeconds <= 0) return null;
  const total = Math.floor(totalSeconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h <= 0) return `${m} mins`;
  return `${h} hrs ${String(m).padStart(2, "0")} mins`;
}

/** Skeleton shown when the dialog is open but the asset isn't loaded yet
 * (e.g. refresh with `?title=` while the library is still fetching).
 * Mirrors the real layout with `sr-skeleton` blocks so there is no
 * layout shift when the content swaps in. */
function TitleDialogSkeleton({ onClose }: { onClose: () => void }) {
  return (
    <DialogShell open labelledBy="hx-details-title" describedBy="hx-details-desc" width="lg" onClose={onClose}>
      <div className="relative flex max-h-[90vh] flex-col overflow-hidden overflow-y-auto" aria-busy="true">
        <p role="status" className="sr-only">
          Loading title details
        </p>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close details"
          className="sr-focusable absolute right-4 top-4 z-30 flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.62] text-white transition hover:bg-white hover:text-black"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <h2 id="hx-details-title" className="sr-only">
          Loading title
        </h2>

        <div aria-hidden="true" className="relative h-[300px] w-full shrink-0 overflow-hidden bg-black sm:h-[380px]">
          <div className="sr-skeleton h-full w-full animate-pulse rounded-none border-0" />
          <div className="absolute inset-0 bg-gradient-to-t from-[#0B0B0C] via-[#0B0B0C]/[.45] to-transparent" />
          <div className="absolute inset-x-8 bottom-5 z-10">
            <div className="sr-skeleton h-[40px] w-2/3 animate-pulse rounded-lg" />
          </div>
        </div>

        <div aria-hidden="true" className="relative z-10 px-8 pb-7">
          <div className="sr-skeleton mt-1 h-[13px] w-1/3 animate-pulse rounded-md" />
          <div className="sr-skeleton mt-2.5 h-[13px] w-1/2 animate-pulse rounded-md" />
          <div className="mt-5">
            <div className="sr-skeleton h-[52px] w-[180px] animate-pulse rounded-full" />
          </div>
          <div className="mt-5 space-y-2">
            <div className="sr-skeleton h-[15px] w-full animate-pulse rounded-md" />
            <div className="sr-skeleton h-[15px] w-full animate-pulse rounded-md" />
            <div className="sr-skeleton h-[15px] w-3/5 animate-pulse rounded-md" />
          </div>
          <div className="mt-6">
            <div className="sr-skeleton h-[11px] w-[52px] animate-pulse rounded-md" />
            <div className="mt-2.5 flex gap-3 pb-1">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="w-[76px] shrink-0">
                  <div className="sr-skeleton h-[76px] w-[76px] animate-pulse rounded-full" />
                  <div className="sr-skeleton mx-auto mt-1.5 h-[12px] w-4/5 animate-pulse rounded-md" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </DialogShell>
  );
}

/** Title-treatment hero, actual runtime, cast with photos. No badges, no rating. */
export function TitleDialog({
  asset,
  isOpen,
  onClose,
  resumeLabel,
}: TitleDialogProps) {
  const router = useRouter();

  useEffect(() => {
    if (isOpen && asset) {
      void probeTitleBandwidth(asset.id);
    }
  }, [isOpen, asset]);

  if (!isOpen) return null;

  // Refresh deep-link (`?title=`) before the library resolves:
  // keep the modal open with skeleton content instead of flashing nothing.
  if (!asset) return <TitleDialogSkeleton onClose={onClose} />;

  const runtime = runtimeLabel(asset.durationSeconds);
  const meta = [asset.releaseYear ? String(asset.releaseYear) : null, runtime]
    .filter(Boolean)
    .join(" · ");
  const cast = (asset.cast ?? []).filter((m) => m && m.name).slice(0, 10);

  const prewarm = () => {
    preloadPlaybackSource(asset.id);
    router.prefetch(`/watch/${asset.id}`);
  };

  return (
    <DialogShell open={isOpen} labelledBy="hx-details-title" describedBy="hx-details-desc" width="lg" onClose={onClose}>
      <div className="relative flex max-h-[90vh] flex-col overflow-hidden overflow-y-auto">
        <button
          type="button"
          onClick={onClose}
          aria-label={`Close details for ${asset.title}`}
          className="sr-focusable absolute right-4 top-4 z-30 flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.62] text-white transition hover:bg-white hover:text-black"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <div className="relative h-[300px] w-full shrink-0 overflow-hidden bg-black sm:h-[380px]">
          {asset.backdropUrl || asset.posterUrl ? (
            <Image
              src={asset.backdropUrl || asset.posterUrl || ""}
              alt=""
              fill
              sizes="(max-width: 880px) 100vw, 880px"
              loading="eager"
              decoding="async"
              className="object-cover object-[center_25%]"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center" aria-hidden="true">
              <Film className="h-16 w-16 text-zinc-700" strokeWidth={1.25} />
            </div>
          )}
          <div aria-hidden="true" className="absolute inset-x-0 top-0 h-[22%] bg-gradient-to-b from-black/[0.45] to-transparent" />
          <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-[#0B0B0C] via-[#0B0B0C]/[.45] to-transparent" />
          {asset.titleTreatmentUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={asset.titleTreatmentUrl}
              alt={asset.title}
              className="absolute inset-x-0 bottom-5 z-10 mx-auto max-h-[38%] w-[72%] object-contain drop-shadow-[0_2px_12px_rgba(0,0,0,0.9)]"
            />
          ) : (
            <h2 id="hx-details-title" className="absolute inset-x-8 bottom-5 z-10 line-clamp-2 text-[40px] font-extrabold leading-[1.02] tracking-[-0.02em] text-white">
              {asset.title}
            </h2>
          )}
        </div>

        <div className="relative z-10 px-8 pb-7">
          {asset.titleTreatmentUrl && (
            <h2 id="hx-details-title" className="sr-only">
              {asset.title}
            </h2>
          )}
          {meta && (
            <p className="font-mono text-[13px] tabular-nums text-[#D4D4D4]">{meta}</p>
          )}
          {asset.genres && asset.genres.length > 0 && (
            <p className="mt-1.5 text-[13px] text-[#A8A8A8]">{asset.genres.join(" · ")}</p>
          )}
          <div className="mt-5">
            <Link
              href={hrefForWatch(asset.id)}
              autoFocus
              aria-label={resumeLabel ? `${resumeLabel}, ${asset.title}` : `Play ${asset.title}`}
              onPointerDown={prewarm}
              onFocus={prewarm}
              onClick={onClose}
              className="sr-focusable inline-flex h-[52px] min-w-[180px] items-center justify-center gap-2.5 rounded-full bg-white px-[30px] text-[17px] font-bold text-black transition-colors duration-150 hover:bg-[#E8E8E8] active:bg-[#D4D4D4]"
            >
              <Play className="h-5 w-5 fill-black" aria-hidden="true" />
              {resumeLabel ?? "Play"}
            </Link>
          </div>
          {asset.synopsis && (
            <p id="hx-details-desc" className="mt-5 line-clamp-4 max-w-[62ch] text-base leading-[1.55] text-[#D4D4D4]">
              {asset.synopsis}
            </p>
          )}
          {asset.tagline && (
            <p className="mt-2 text-[15px] italic leading-relaxed text-white/60">{asset.tagline}</p>
          )}
          {cast.length > 0 && (
            <div className="mt-6">
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-white/45">Cast</p>
              <div className="scrollbar-none mt-2.5 flex gap-3 overflow-x-auto pb-1">
                {cast.map((member) => (
                  <div key={`${member.name}-${member.order}`} className="w-[76px] shrink-0 text-center">
                    {member.profileUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={member.profileUrl}
                        alt=""
                        loading="lazy"
                        className="h-[76px] w-[76px] rounded-full object-cover"
                      />
                    ) : (
                      <div className="flex h-[76px] w-[76px] items-center justify-center rounded-full bg-white/[0.07] font-mono text-lg text-white/40" aria-hidden="true">
                        {member.name.charAt(0)}
                      </div>
                    )}
                    <p className="mt-1.5 truncate text-xs font-semibold text-white">{member.name}</p>
                    {member.character && <p className="truncate text-[11px] text-white/50">{member.character}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </DialogShell>
  );
}
