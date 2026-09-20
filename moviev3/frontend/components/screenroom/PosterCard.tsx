"use client";

import React, { useState } from "react";
import Image from "next/image";
import { Film, Play } from "lucide-react";
import type { LibraryAsset } from "@/types/v3";

interface PosterCardProps {
  asset: LibraryAsset;
  onOpenDetails: (asset: LibraryAsset) => void;
  onPlay: (asset: LibraryAsset) => void;
  playingId: string | null;
  eager?: boolean;
}

function TitleOverlay({ src, ready }: { src: string; ready: boolean }) {
  const [ok, setOk] = React.useState(true);
  const [done, setDone] = React.useState(false);
  // Sync with the card: never paint before the poster beneath it, so the
  // treatment can never float in early on slow networks.
  if (!ok || !ready) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      aria-hidden="true"
      onError={() => setOk(false)}
      onLoad={() => setDone(true)}
      className={`pointer-events-none absolute inset-x-0 bottom-[5%] z-10 mx-auto w-[84%] drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)] transition-opacity duration-200 ${done ? "opacity-100" : "opacity-0"}`}
    />
  );
}

/**
 * Floating cover — art only. No overlay, no badges, no text on the image.
 * Cover click → details modal. Play circle → measured direct play.
 */
export function PosterCard({ asset, onOpenDetails, onPlay, playingId, eager }: PosterCardProps) {
  const [loaded, setLoaded] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const busy = playingId === asset.id;
  // Overlay sync: paint only once the art beneath is confirmed on screen
  // (or confirmed missing) — the small PNG otherwise wins the race
  // against the optimizer-routed poster and floats over an empty card.
  const artReady = loaded || posterFailed || !asset.posterUrl;
  return (
    <article className="group relative w-full">
      <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-[#14161C] transition-all duration-200 ease-out group-hover:-translate-y-1.5 group-hover:scale-[1.04] group-hover:shadow-[0_24px_48px_rgba(0,0,0,0.8)]">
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
            sizes="(max-width: 600px) 80vw, (max-width: 900px) 45vw, (max-width: 1280px) 30vw, 370px"
            loading={eager ? "eager" : "lazy"}
            fetchPriority={eager ? "high" : "auto"}
            decoding="async"
            onLoad={() => setLoaded(true)}
            onError={() => setPosterFailed(true)}
            className={`object-cover object-center transition-opacity duration-300 ${loaded ? "opacity-100" : "opacity-0"}`}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center" aria-hidden="true">
            <Film className="h-8 w-8 text-[#2A2A2E]" strokeWidth={1.25} />
            <span className="line-clamp-3 text-xl font-extrabold leading-tight text-white">{asset.title}</span>
          </div>
        )}
        {asset.titleTreatmentUrl && <TitleOverlay src={asset.titleTreatmentUrl} ready={artReady} />}
        <button
          type="button"
          onClick={() => onPlay(asset)}
          disabled={busy}
          aria-label={busy ? `Measuring connection for ${asset.title}` : `Play ${asset.title}`}
          className="sr-focusable absolute inset-0 z-20 m-auto flex h-[72px] w-[72px] items-center justify-center rounded-full bg-white/95 opacity-0 shadow-[0_8px_32px_rgba(0,0,0,0.6)] transition-all duration-200 hover:scale-105 disabled:cursor-wait group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <Play className="ml-1 h-7 w-7 fill-black text-black" aria-hidden="true" />
        </button>
      </div>
    </article>
  );
}
