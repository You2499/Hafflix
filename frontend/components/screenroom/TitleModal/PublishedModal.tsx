"use client";

import React, { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Play, Star, X } from "lucide-react";
import type { LibraryAsset } from "@/types/v3";
import { useCapability } from "@/lib/capability";
import { viewerDuration } from "@/lib/catalog-selectors";
import { hrefForWatch } from "@/lib/watch-handoff";
import { preloadPlaybackSource } from "@/lib/playback-cache";
import { probeTitleBandwidth } from "@/lib/network-probe";
import { DialogShell } from "../primitives/DialogShell";
import { HeroArt } from "./HeroArt";
import { FactRow, ModalChip, ModalClose, StaticBlock } from "./ModalBits";

interface PublishedModalProps {
  asset: LibraryAsset | null;
  isOpen: boolean;
  onClose: () => void;
  resumeLabel: string | null;
}

function tierShort(quality: LibraryAsset["quality"]): string | null {
  const tier = quality?.tierKey;
  if (tier === "t2160") return "4K";
  if (tier === "t1440") return "1440p";
  if (tier === "t1080") return "1080p";
  if (tier === "t720") return "720p";
  if (tier === "t480") return "480p";
  return quality?.resolution ?? null;
}

function DeviceCapabilities() {
  const { capability, probing } = useCapability();
  if (probing || !capability) return null;
  // Verified decode proofs, not MIME strings — same source the player uses.
  const rows: Array<{ label: string; ok: boolean | null; note?: string }> = [
    {
      label: "4K Ultra HD",
      ok: capability.maxWidth != null ? capability.maxWidth >= 3840 : null,
    },
    { label: "HDR display", ok: capability.hdr },
    {
      label: "Dolby Vision",
      ok:
        capability.dolbyVisionP5 || capability.dolbyVisionP8
          ? true
          : capability.dolbyVisionP5 === false && capability.dolbyVisionP8 === false
            ? false
            : null,
    },
    {
      label: "HEVC",
      ok: capability.hevcVerified ?? (capability.nativeHls ? capability.hevc : null),
      note: capability.firefoxCapped ? "Firefox plays H.264" : undefined,
    },
    {
      label: "AV1",
      ok: capability.av1Verified ?? (capability.nativeHls ? (capability.av1 ?? null) : null),
    },
  ];
  return (
    <div>
      <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-white/45">
        On this browser
      </p>
      <ul className="mt-1.5 space-y-1">
        {rows.map((row) => (
          <li
            key={row.label}
            className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-[#D4D4D4]"
          >
            {row.ok == null ? (
              <span className="h-3 w-3 rounded-full bg-white/20" aria-label="unknown" />
            ) : row.ok ? (
              <Check className="h-3 w-3 text-emerald-400" aria-label="supported" />
            ) : (
              <X className="h-3 w-3 text-white/30" aria-label="unsupported" />
            )}
            <span className={row.ok === false ? "text-white/40" : undefined}>{row.label}</span>
            {row.note && row.ok === false ? (
              <span className="text-white/40">· {row.note}</span>
            ) : null}
          </li>
        ))}
      </ul>
      {capability.qualified === false ? (
        <p className="mt-1.5 font-mono text-[11px] text-amber-300">Probes incomplete — playing safe SDR.</p>
      ) : null}
    </div>
  );
}

export function PublishedModal({ asset, isOpen, onClose, resumeLabel }: PublishedModalProps) {
  const router = useRouter();

  useEffect(() => {
    if (isOpen && asset) {
      void probeTitleBandwidth(asset.id);
    }
  }, [isOpen, asset]);

  // Hook order stays stable across open/close.
  const { capability, probing: capabilityProbing } = useCapability();

  if (!isOpen) return null;

  if (!asset) {
    return (
      <DialogShell open labelledBy="hx-details-title" width="lg" onClose={onClose}>
        <div className="relative flex max-h-[90vh] flex-col overflow-hidden overflow-y-auto scrollbar-none" aria-busy="true">
          <p role="status" className="sr-only">
            Loading title details
          </p>
          <ModalClose label="Close details" onClose={onClose} />
          <div className="h-[400px] w-full shrink-0 bg-black">
            <StaticBlock className="h-full w-full" />
          </div>
          <div className="px-8 pb-8 pt-6" aria-hidden="true">
            <StaticBlock className="h-[13px] w-2/5 rounded-md" />
            <div className="mt-5 grid gap-8 sm:grid-cols-[minmax(0,1fr)_230px]">
              <div className="space-y-2">
                <StaticBlock className="h-[15px] w-full rounded-md" />
                <StaticBlock className="h-[15px] w-3/5 rounded-md" />
              </div>
              <div className="space-y-2">
                <StaticBlock className="h-[13px] w-full rounded-md" />
                <StaticBlock className="h-[13px] w-4/5 rounded-md" />
              </div>
            </div>
          </div>
        </div>
      </DialogShell>
    );
  }

  const duration = viewerDuration(asset.durationSeconds);
  const meta = [asset.releaseYear ? String(asset.releaseYear) : null, duration]
    .filter(Boolean)
    .join(" · ");
  const cast = (asset.cast ?? []).filter((m) => m && m.name).slice(0, 8);
  const quality = asset.quality;
  const res = tierShort(quality);
  const audioLabel =
    quality?.audioLabel ??
    (quality?.audioChannels != null && quality.audioChannels >= 6 ? "Surround" : null);

  const plays4k = capability != null && capability.maxWidth != null && capability.maxWidth >= 3840;
  const playsHdr = capability != null && capability.hdr === true;
  const playsDv =
    capability != null && (capability.dolbyVisionP5 === true || capability.dolbyVisionP8 === true);
  const showRes = res != null && (res !== "4K" || plays4k);
  const showDv = quality?.dolbyVision === true && playsDv;
  const showHdr = !showDv && quality?.hdr != null && playsHdr;

  const prewarm = () => {
    preloadPlaybackSource(asset.id);
    router.prefetch(`/watch/${asset.id}`);
  };

  return (
    <DialogShell open={isOpen} labelledBy="hx-details-title" describedBy="hx-details-desc" width="lg" onClose={onClose}>
      <div className="relative flex max-h-[90vh] flex-col overflow-hidden overflow-y-auto scrollbar-none">
        <ModalClose label={`Close details for ${asset.title}`} onClose={onClose} />
        <HeroArt
          src={asset.backdropUrl || asset.posterUrl}
          title={asset.title}
          titleId="hx-details-title"
          treatmentUrl={asset.titleTreatmentUrl}
          treatmentDisplay={asset.titleTreatmentDisplay}
        />

        <div className="-mt-px px-8 pb-8 pt-6">
          <div>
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

          <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-2">
            {meta && <p className="font-mono text-[13px] tabular-nums text-[#D4D4D4]">{meta}</p>}
            {asset.voteAverage != null && Number.isFinite(asset.voteAverage) && (
              <span className="inline-flex items-center gap-1 font-mono text-[13px] tabular-nums text-[#D4D4D4]">
                <Star className="h-3.5 w-3.5 fill-[#E50914] text-[#E50914]" aria-hidden="true" />
                {asset.voteAverage.toFixed(1)}
              </span>
            )}
            {capabilityProbing ? (
              <>
                <StaticBlock className="h-[22px] w-14 rounded" />
                <StaticBlock className="h-[22px] w-16 rounded" />
              </>
            ) : (
              <>
                {showRes && res ? <ModalChip>{res}</ModalChip> : null}
                {showDv ? <ModalChip>Dolby Vision</ModalChip> : showHdr ? <ModalChip>HDR</ModalChip> : null}
              </>
            )}
            {audioLabel && <ModalChip>{audioLabel}</ModalChip>}
          </div>

          <div className="mt-5 grid gap-8 sm:grid-cols-[minmax(0,1fr)_230px]">
            <div>
              {asset.synopsis && (
                <p id="hx-details-desc" className="max-w-[62ch] text-[15px] leading-[1.6] text-[#D4D4D4]">
                  {asset.synopsis}
                </p>
              )}
            </div>
            <div className="space-y-2.5">
              {cast.length > 0 && (
                <FactRow label="Cast">
                  {cast.slice(0, 4).map((m) => m.name).join(", ")}
                  {cast.length > 4 ? ", more" : ""}
                </FactRow>
              )}
              {asset.genres && asset.genres.length > 0 && (
                <FactRow label="Genres">{asset.genres.join(", ")}</FactRow>
              )}
              {audioLabel && <FactRow label="Sound">{audioLabel}</FactRow>}
              {(res || quality?.dolbyVision || quality?.hdr) && (
                <FactRow label="Picture">
                  {[showRes ? res : null, showDv ? "Dolby Vision" : showHdr ? "HDR" : null]
                    .filter(Boolean)
                    .join(" · ")}
                </FactRow>
              )}
              <DeviceCapabilities />
            </div>
          </div>

          {cast.length > 0 && (
            <div className="mt-7">
              <div className="scrollbar-none mt-2.5 flex gap-3 overflow-x-auto pb-1">
                {cast.map((member) => (
                  <div key={`${member.name}-${member.order}`} className="w-[64px] shrink-0 text-center">
                    {member.profileUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={member.profileUrl}
                        alt=""
                        loading="lazy"
                        draggable={false}
                        className="h-[64px] w-[64px] rounded-full object-cover"
                      />
                    ) : (
                      <div className="flex h-[64px] w-[64px] items-center justify-center rounded-full bg-white/[0.07] font-mono text-lg text-white/40" aria-hidden="true">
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
