"use client";

import React, { useState } from "react";
import Image from "next/image";
import { Film, Play, X } from "lucide-react";
import type { LibraryAsset } from "@/types/v3";
import { treatmentOverlayStyle } from "@/lib/treatment";
import { ProgressRule } from "./primitives/ProgressRule";

export interface ResumeState {
  asset: LibraryAsset;
  fraction: number;
  percent: number;
  remaining: string;
  resumeAt: number;
}

interface ResumeCardProps {
  item: ResumeState;
  onOpenDetails: (asset: LibraryAsset) => void;
  onPlay: (asset: LibraryAsset, resumeAt: number) => void;
  playingId: string | null;
  onRemove: (assetId: string) => void;
  eager?: boolean;
}

/** Clean-cover resume tile. Progress below tile, never overlaid. */
export function ResumeCard({ item, onOpenDetails, onPlay, playingId, onRemove, eager }: ResumeCardProps) {
  const { asset, fraction, percent, remaining, resumeAt } = item;
  const [posterLoaded, setPosterLoaded] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const [treatmentLoaded, setTreatmentLoaded] = useState(false);
  const [treatmentFailed, setTreatmentFailed] = useState(false);
  const busy = playingId === asset.id;
  const hasTreatment = !!asset.titleTreatmentUrl;
  const posterSettled = posterLoaded || posterFailed || !asset.posterUrl;
  const treatmentSettled = treatmentLoaded || treatmentFailed || !hasTreatment;
  const ready = posterSettled && treatmentSettled;
  const showTreatment = ready && posterLoaded && treatmentLoaded;
  return (
    <article className="group relative w-full">
      <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-[#181818]">
        <button
          type="button"
          onClick={() => onOpenDetails(asset)}
          aria-label={`${asset.title}, details`}
          className="sr-focusable-over-art absolute inset-0 z-10 rounded-xl"
        >
          <span className="sr-only">{asset.title}</span>
        </button>
        {asset.posterUrl ? (
          <Image
            src={asset.posterUrl}
            alt=""
            fill
            sizes="(max-width: 600px) 70vw, (max-width: 900px) 45vw, (max-width: 1280px) 30vw, 370px"
            loading={eager ? "eager" : "lazy"}
            fetchPriority={eager ? "high" : "auto"}
            decoding="async"
            draggable={false}
            onLoad={() => setPosterLoaded(true)}
            onError={() => setPosterFailed(true)}
            className={`object-cover object-center transition-opacity duration-150 ease-out ${ready && posterLoaded ? "opacity-100" : "opacity-0"}`}
            data-loaded={posterLoaded}
          />
        ) : null}
        {(!asset.posterUrl || (ready && posterFailed)) && (
          <div className="flex h-full w-full items-center justify-center p-3 text-center" aria-hidden="true">
            <Film className="h-8 w-8 text-[#333333]" strokeWidth={1.25} />
          </div>
        )}
        {asset.titleTreatmentUrl ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute z-10 origin-bottom"
            style={treatmentOverlayStyle(asset.titleTreatmentDisplay, { y: 5, w: 76 })}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={asset.titleTreatmentUrl}
              alt=""
              draggable={false}
              decoding="async"
              onLoad={() => setTreatmentLoaded(true)}
              onError={() => setTreatmentFailed(true)}
              className={`w-full transition-opacity duration-150 ease-out ${showTreatment ? "opacity-100" : "opacity-0"}`}
            />
          </div>
        ) : null}
        <button
          type="button"
          onClick={() => onPlay(asset, resumeAt)}
          disabled={busy}
          aria-label={busy ? `Loading ${asset.title}` : `Resume ${asset.title}, ${remaining}`}
          className="sr-focusable absolute inset-0 z-20 m-auto flex h-[52px] w-[52px] items-center justify-center rounded-full bg-white/95 opacity-0 transition-opacity duration-150 ease-out disabled:cursor-wait group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <Play className="ml-0.5 h-5 w-5 fill-black text-black" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label={`Remove ${asset.title} from continue watching`}
          onClick={() => onRemove(asset.id)}
          className="sr-focusable absolute right-2.5 top-2.5 z-20 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 font-sans text-white/70 opacity-0 transition-colors duration-150 ease-out hover:bg-black/80 hover:text-white group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <div className="mx-auto mt-2.5 w-[65%]">
        <ProgressRule
          fraction={fraction}
          label={`${asset.title} watched`}
          valuetext={`${percent} percent, ${remaining}`}
          tone="signal"
          height={3}
        />
      </div>
    </article>
  );
}
