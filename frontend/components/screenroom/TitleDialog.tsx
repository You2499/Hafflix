"use client";

import React, { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Film, Play, Star, X, Check, XCircle } from "lucide-react";
import type { LibraryAsset } from "@/types/v3";
import { treatmentOverlayStyle, treatmentScale } from "@/lib/treatment";
import { useCapability } from "@/lib/capability";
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

function resolutionShort(quality: {
  resolution?: string | null;
  tierKey?: string | null;
  primaryWidth?: number | null;
  primaryHeight?: number | null;
} | null | undefined): string | null {
  if (!quality) return null;
  // Canonical tier from the backend when present; legacy substring
  // matching only as fallback for old cached payloads.
  const byTier: Record<string, string> = {
    t2160: "4K",
    t1440: "1440p",
    t1080: "1080p",
    t720: "720p",
    t480: "480p",
  };
  if (quality.tierKey && byTier[quality.tierKey]) return byTier[quality.tierKey];
  const resolution = quality.resolution;
  if (!resolution) return null;
  if (resolution.includes("2160") || resolution.includes("4K")) return "4K";
  if (resolution.includes("1440")) return "1440p";
  if (resolution.includes("1080")) return "1080p";
  if (resolution.includes("720")) return "720p";
  if (resolution.includes("480")) return "480p";
  return resolution;
}

function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded border border-white/30 px-1.5 py-px text-[11px] font-semibold tracking-wide text-white/80">
      {children}
    </span>
  );
}

function SideRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <p className="text-[13px] leading-relaxed">
      <span className="text-white/40">{label}: </span>
      <span className="text-[#D4D4D4]">{children}</span>
    </p>
  );
}

/** Device playback capability, from the shared probe — same source the
 *  player and the stats panel read, so the modal can never promise what
 *  the device can't play. Skeleton rows while probing. */
function DeviceCapabilityBlock() {
  const { capability, probing } = useCapability();
  const rows: Array<{ label: string; ok: boolean | null }> =
    probing || !capability
      ? []
      : [
          {
            label: "4K Ultra HD",
            ok:
              capability.maxWidth != null
                ? capability.maxWidth >= 3840
                : null,
          },
          { label: "HDR", ok: capability.hdr },
          {
            label: "Dolby Vision",
            ok:
              capability.dolbyVisionP5 || capability.dolbyVisionP8
                ? true
                : capability.dolbyVisionP5 === false &&
                    capability.dolbyVisionP8 === false
                  ? false
                  : null,
          },
          { label: "HEVC", ok: capability.hevc },
          {
            label: "AV1",
            ok: capability.av1Verified ?? capability.av1 ?? null,
          },
        ];
  return (
    <div>
      <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-white/45">
        On this device
      </p>
      {probing || !capability ? (
        <div className="mt-2 space-y-1.5" aria-hidden="true">
          <div className="sr-skeleton h-[14px] w-3/4 animate-pulse rounded" />
          <div className="sr-skeleton h-[14px] w-2/3 animate-pulse rounded" />
          <div className="sr-skeleton h-[14px] w-1/2 animate-pulse rounded" />
        </div>
      ) : (
        <ul className="mt-1.5 space-y-1">
          {rows.map((row) => (
            <li
              key={row.label}
              className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-[#D4D4D4]"
            >
              {row.ok == null ? (
                <span className="sr-skeleton h-3 w-3 animate-pulse rounded-full" aria-label="probing" />
              ) : row.ok ? (
                <Check className="h-3 w-3 text-emerald-400" aria-label="supported" />
              ) : (
                <XCircle className="h-3 w-3 text-white/30" aria-label="unsupported" />
              )}
              <span className={row.ok === false ? "text-white/40" : undefined}>{row.label}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Skeleton shown when the dialog is open but the asset isn't loaded yet
 * (e.g. refresh with `?title=` while the library is still fetching).
 * Mirrors the real layout with `sr-skeleton` blocks so there is no
 * layout shift when the content swaps in. */
function TitleDialogSkeleton({ onClose }: { onClose: () => void }) {
  return (
    <DialogShell open labelledBy="hx-details-title" describedBy="hx-details-desc" width="lg" onClose={onClose}>
      <div className="scrollbar-none relative flex max-h-[90vh] flex-col overflow-hidden overflow-y-auto" aria-busy="true">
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

        <div aria-hidden="true" className="relative h-[340px] w-full shrink-0 overflow-hidden bg-black sm:h-[440px]">
          <div className="sr-skeleton h-full w-full animate-pulse rounded-none border-0" />
          <div className="absolute inset-0 bg-gradient-to-t from-[#0B0B0C] via-[#0B0B0C]/[.45] to-transparent" />
          <div className="absolute bottom-24 left-8 z-10 w-1/2">
            <div className="sr-skeleton h-[44px] w-full animate-pulse rounded-lg" />
          </div>
          <div className="absolute inset-x-8 bottom-7 z-20">
            <div className="sr-skeleton h-[52px] w-[180px] animate-pulse rounded-full" />
          </div>
        </div>

        <div aria-hidden="true" className="relative z-10 px-8 pb-8 pt-7">
          <div className="sr-skeleton h-[13px] w-2/5 animate-pulse rounded-md" />
          <div className="mt-6 grid gap-8 sm:grid-cols-[minmax(0,1fr)_220px]">
            <div className="space-y-2">
              <div className="sr-skeleton h-[15px] w-full animate-pulse rounded-md" />
              <div className="sr-skeleton h-[15px] w-full animate-pulse rounded-md" />
              <div className="sr-skeleton h-[15px] w-3/5 animate-pulse rounded-md" />
            </div>
            <div className="space-y-2">
              <div className="sr-skeleton h-[13px] w-full animate-pulse rounded-md" />
              <div className="sr-skeleton h-[13px] w-4/5 animate-pulse rounded-md" />
            </div>
          </div>
          <div className="mt-7">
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

/** Cinematic details: backdrop hero with treatment, overlapping actions,
 * meta + quality chips, synopsis beside a data sidebar, photo cast strip. */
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

  // Atomic hero paint: backdrop + treatment appear in the same commit.
  const [backdropLoaded, setBackdropLoaded] = useState(false);
  const [backdropFailed, setBackdropFailed] = useState(false);
  const [heroTreatmentLoaded, setHeroTreatmentLoaded] = useState(false);
  const [heroTreatmentFailed, setHeroTreatmentFailed] = useState(false);
  const assetKey = asset?.id ?? null;
  useEffect(() => {
    setBackdropLoaded(false);
    setBackdropFailed(false);
    setHeroTreatmentLoaded(false);
    setHeroTreatmentFailed(false);
  }, [assetKey]);

  // Capability probe for badge gating — called unconditionally (before any
  // early return) so hook order stays stable across open/close.
  const { capability, probing: capabilityProbing } = useCapability();

  if (!isOpen) return null;

  // Refresh deep-link (`?title=`) before the library resolves:
  // keep the modal open with skeleton content instead of flashing nothing.
  if (!asset) return <TitleDialogSkeleton onClose={onClose} />;

  const runtime = runtimeLabel(asset.durationSeconds);
  const hasHeroArt = !!(asset.backdropUrl || asset.posterUrl);
  const hasHeroTreatment = !!asset.titleTreatmentUrl;
  const heroReady =
    (backdropLoaded || backdropFailed || !hasHeroArt) &&
    (heroTreatmentLoaded || heroTreatmentFailed || !hasHeroTreatment);
  const showHeroTreatment = heroReady && backdropLoaded && heroTreatmentLoaded;
  const heroScale = treatmentScale(asset);
  const heroPlacement = asset.titleTreatmentDisplay;
  const heroPlaced =
    heroPlacement != null &&
    (heroPlacement.x != null || heroPlacement.y != null || heroPlacement.w != null);
  const meta = [asset.releaseYear ? String(asset.releaseYear) : null, runtime]
    .filter(Boolean)
    .join(" · ");
  const cast = (asset.cast ?? []).filter((m) => m && m.name).slice(0, 10);
  const quality = asset.quality;
  const resShort = resolutionShort(quality);
  const audioLabel =
    quality?.audioLabel ??
    (quality?.audioChannels != null && quality.audioChannels >= 6 ? "Surround" : null);
  const pictureSpecs = [
    resShort === "4K" ? "4K" : quality?.resolution,
    quality?.dolbyVision ? "Dolby Vision" : quality?.hdr ? "HDR" : null,
    quality?.fps ? `${quality.fps} fps` : null,
  ].filter(Boolean);
  const soundSpecs = [
    audioLabel,
    quality?.languages?.length ? quality.languages.map((l) => l.toUpperCase()).join(" · ") : null,
  ].filter(Boolean);

  const prewarm = () => {
    preloadPlaybackSource(asset.id);
    router.prefetch(`/watch/${asset.id}`);
  };

  // Capability-gated badges: a chip is a playback promise, so it renders
  // only after the shared probe verifies THIS browser can actually play
  // it — never a 4K tag on a 1080p-only stack. Skeleton pills meanwhile.
  // (useCapability runs above, before the early returns.)
  const plays4k =
    capability != null && capability.maxWidth != null && capability.maxWidth >= 3840;
  const playsHdr = capability != null && capability.hdr === true;
  const playsDv =
    capability != null && (capability.dolbyVisionP5 === true || capability.dolbyVisionP8 === true);
  const showResChip = resShort != null && (resShort !== "4K" || plays4k);
  const showDvChip = (quality?.dolbyVision === true && playsDv) || false;
  const showHdrChip = !showDvChip && quality?.hdr != null && playsHdr;

  return (
    <DialogShell open={isOpen} labelledBy="hx-details-title" describedBy="hx-details-desc" width="lg" onClose={onClose}>
      <div className="scrollbar-none relative flex max-h-[90vh] flex-col overflow-hidden overflow-y-auto">
        <button
          type="button"
          onClick={onClose}
          aria-label={`Close details for ${asset.title}`}
          className="sr-focusable absolute right-4 top-4 z-30 flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.62] text-white transition hover:bg-white hover:text-black"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <div className="relative h-[340px] w-full shrink-0 overflow-hidden bg-black sm:h-[440px]">
          {hasHeroArt ? (
            <Image
              src={asset.backdropUrl || asset.posterUrl || ""}
              alt=""
              fill
              sizes="(max-width: 880px) 100vw, 880px"
              loading="eager"
              decoding="async"
              draggable={false}
              onLoad={() => setBackdropLoaded(true)}
              onError={() => setBackdropFailed(true)}
              className={`object-cover object-[center_25%] transition-opacity duration-300 ${heroReady && backdropLoaded ? "opacity-100" : "opacity-0"}`}
            />
          ) : null}
          {(!hasHeroArt || (heroReady && backdropFailed)) && (
            <div className="flex h-full w-full items-center justify-center" aria-hidden="true">
              <Film className="h-16 w-16 text-zinc-700" strokeWidth={1.25} />
            </div>
          )}
          <div aria-hidden="true" className="absolute inset-x-0 top-0 h-[22%] bg-gradient-to-b from-black/[0.45] to-transparent" />
          <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-[#0B0B0C] via-[#0B0B0C]/[.55] to-transparent" />
          {asset.titleTreatmentUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={asset.titleTreatmentUrl}
              alt=""
              aria-hidden="true"
              draggable={false}
              decoding="async"
              onLoad={() => setHeroTreatmentLoaded(true)}
              onError={() => setHeroTreatmentFailed(true)}
              className={`pointer-events-none absolute z-10 max-h-[32%] object-contain drop-shadow-[0_2px_12px_rgba(0,0,0,0.9)] transition-opacity duration-300 ${showHeroTreatment ? "opacity-100" : "opacity-0"} ${
                heroPlaced ? "" : "bottom-24 left-8 w-[52%]"
              }`}
              style={
                heroPlaced
                  ? treatmentOverlayStyle(asset.titleTreatmentDisplay, { y: 22, w: 52 })
                  : heroScale !== 1
                    ? { width: `calc(52% * ${heroScale})` }
                    : undefined
              }
            />
          ) : (
            <h2 id="hx-details-title" className="absolute inset-x-8 bottom-24 z-10 line-clamp-2 text-[40px] font-extrabold leading-[1.02] tracking-[-0.02em] text-white">
              {asset.title}
            </h2>
          )}
          <div className="absolute inset-x-8 bottom-7 z-20 flex items-center gap-3">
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
        </div>

        <div className="relative z-10 px-8 pb-8 pt-7">
          {asset.titleTreatmentUrl && (
            <h2 id="hx-details-title" className="sr-only">
              {asset.title}
            </h2>
          )}
          {(meta || asset.voteAverage != null || resShort || quality?.dolbyVision || quality?.hdr || audioLabel) && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              {meta && (
                <p className="font-mono text-[13px] tabular-nums text-[#D4D4D4]">{meta}</p>
              )}
              {asset.voteAverage != null && Number.isFinite(asset.voteAverage) && (
                <span className="inline-flex items-center gap-1 font-mono text-[13px] tabular-nums text-[#D4D4D4]">
                  <Star className="h-3.5 w-3.5 fill-[#E50914] text-[#E50914]" aria-hidden="true" />
                  {asset.voteAverage.toFixed(1)}
                </span>
              )}
              {capabilityProbing ? (
                <>
                  <span aria-hidden="true" className="sr-skeleton h-[22px] w-14 animate-pulse rounded" />
                  <span aria-hidden="true" className="sr-skeleton h-[22px] w-16 animate-pulse rounded" />
                </>
              ) : (
                <>
                  {showResChip && resShort ? <Chip>{resShort}</Chip> : null}
                  {showDvChip ? (
                    <Chip>Dolby Vision</Chip>
                  ) : showHdrChip ? (
                    <Chip>HDR</Chip>
                  ) : null}
                </>
              )}
              {audioLabel && <Chip>{audioLabel}</Chip>}
            </div>
          )}

          <div className="mt-5 grid gap-8 sm:grid-cols-[minmax(0,1fr)_230px]">
            <div>
              {asset.tagline && (
                <p className="text-[15px] italic leading-relaxed text-white/60">{asset.tagline}</p>
              )}
              {asset.synopsis && (
                <p id="hx-details-desc" className={`max-w-[62ch] text-[15px] leading-[1.6] text-[#D4D4D4] ${asset.tagline ? "mt-2" : ""}`}>
                  {asset.synopsis}
                </p>
              )}
            </div>
            <div className="space-y-2.5">
              {cast.length > 0 && (
                <SideRow label="Cast">
                  {cast.slice(0, 4).map((m) => m.name).join(", ")}
                  {cast.length > 4 ? ", more" : ""}
                </SideRow>
              )}
              {asset.genres && asset.genres.length > 0 && (
                <SideRow label="Genres">{asset.genres.join(", ")}</SideRow>
              )}
              {soundSpecs.length > 0 && (
                <SideRow label="Sound">{soundSpecs.join(" · ")}</SideRow>
              )}
              {pictureSpecs.length > 0 && (
                <SideRow label="Picture">{pictureSpecs.join(" · ")}</SideRow>
              )}
              <DeviceCapabilityBlock />
            </div>
          </div>

          {cast.length > 0 && (
            <div className="mt-7">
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
                        draggable={false}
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
