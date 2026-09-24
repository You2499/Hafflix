"use client";

import React, { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Check, Star, X } from "lucide-react";
import type { LibraryAsset } from "@/types/v3";
import { useCapability } from "@/lib/capability";
import { viewerDuration } from "@/lib/catalog-selectors";
import { hrefForWatch } from "@/lib/watch-handoff";
import { preloadPlaybackSource } from "@/lib/playback-cache";
import { probeTitleBandwidth } from "@/lib/network-probe";
import { ActionButton } from "../primitives/ActionButton";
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
      <p className="font-sans text-caption-uppercase uppercase text-white/45">
        This browser
      </p>
      <ul className="mt-1.5 space-y-1">
        {rows.map((row) => (
          <li
            key={row.label}
            className="tnum flex items-center gap-1.5 font-sans text-[11px] text-[#D4D4D4]"
          >
            {row.ok == null ? (
              <span className="h-3 w-3 rounded-full bg-[#333333]" aria-label="unknown" />
            ) : row.ok ? (
              <Check className="h-3 w-3 text-[#33D17A]" aria-label="supported" />
            ) : (
              <X className="h-3 w-3 text-[#666666]" aria-label="unsupported" />
            )}
            <span className={row.ok === false ? "text-white/45" : undefined}>{row.label}</span>
            {row.note && row.ok === false ? (
              <span className="text-white/45">· {row.note}</span>
            ) : null}
          </li>
        ))}
      </ul>
      {capability.qualified === false ? (
        <p className="tnum mt-1.5 font-sans text-[11px] text-[#F59E0B]">Probes incomplete. Playing SDR.</p>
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
          <div className="px-6 pb-6 pt-6" aria-hidden="true">
            <StaticBlock className="h-[13px] w-2/5 rounded-md" />
            <div className="mt-5 grid gap-6 sm:grid-cols-[minmax(0,1fr)_230px]">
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

        <div className="-mt-px bg-[#181818] px-6 pb-6 pt-6">
          <div>
            <ActionButton
              variant="play"
              size="lg"
              label={resumeLabel ?? "Play"}
              ariaLabel={resumeLabel ? `${resumeLabel}, ${asset.title}` : `Play ${asset.title}`}
              href={hrefForWatch(asset.id)}
              onPress={onClose}
              onPointerDown={prewarm}
              onFocus={prewarm}
              autoFocus
              leadingIcon="play"
            />
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-2">
            {meta && <p className="tnum font-sans text-[13px] text-[#D4D4D4]">{meta}</p>}
            {asset.voteAverage != null && Number.isFinite(asset.voteAverage) && (
              <span className="tnum inline-flex items-center gap-1 font-sans text-[13px] text-[#D4D4D4]">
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

          <div className="mt-5 grid gap-6 sm:grid-cols-[minmax(0,1fr)_230px]">
            <div>
              {asset.synopsis && (
                <p id="hx-details-desc" className="max-w-[62ch] font-sans text-[15px] leading-[1.6] text-[#D4D4D4]">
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
            <div className="mt-6">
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
                      <div className="tnum flex h-[64px] w-[64px] items-center justify-center rounded-full bg-[#222222] font-sans text-lg text-white/45" aria-hidden="true">
                        {member.name.charAt(0)}
                      </div>
                    )}
                    <p className="mt-1.5 truncate font-sans text-xs font-semibold text-white">{member.name}</p>
                    {member.character && <p className="truncate font-sans text-[11px] text-white/60">{member.character}</p>}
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
