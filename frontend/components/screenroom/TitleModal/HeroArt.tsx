"use client";

import React, { useState } from "react";
import Image from "next/image";
import { Film } from "lucide-react";
import { treatmentOverlayStyle, treatmentScale } from "@/lib/treatment";

interface HeroArtProps {
  src: string | null;
  title: string;
  titleId: string;
  dimmed?: boolean;
  treatmentUrl?: string | null;
  treatmentDisplay?: { x?: number | null; y?: number | null; w?: number | null; scale?: number | null } | null;
}

/** L0 flat canvas, L1 art, L2 flat dim, L3 title. No gradients. */
export function HeroArt({ src, title, titleId, dimmed, treatmentUrl, treatmentDisplay }: HeroArtProps) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [treatmentReady, setTreatmentReady] = useState(false);
  const [treatmentBroken, setTreatmentBroken] = useState(false);
  const showArt = !!src && !failed;
  const heroScale = treatmentScale({ titleTreatmentDisplay: treatmentDisplay as { scale: number } | null });
  const placed =
    treatmentDisplay != null &&
    (treatmentDisplay.x != null || treatmentDisplay.y != null || treatmentDisplay.w != null);

  return (
    <div className="relative h-[400px] w-full shrink-0 overflow-hidden bg-[#0F0F0F]">
      {showArt ? (
        <Image
          src={src as string}
          alt=""
          fill
          sizes="(max-width: 880px) 100vw, 880px"
          loading="eager"
          decoding="async"
          draggable={false}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className={`object-cover object-[center_20%] transition-opacity duration-150 ease-out ${loaded ? "opacity-100" : "opacity-0"} ${
            dimmed ? "brightness-[0.6] saturate-[0.6]" : ""
          }`}
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center" aria-hidden="true">
          <Film className="h-16 w-16 text-[#333333]" strokeWidth={1.25} />
        </div>
      )}
      <div aria-hidden="true" className="absolute inset-0 bg-black/45" />
      {treatmentUrl ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={treatmentUrl}
            alt=""
            aria-hidden="true"
            draggable={false}
            decoding="async"
            onLoad={() => setTreatmentReady(true)}
            onError={() => setTreatmentBroken(true)}
            className={`pointer-events-none absolute z-10 max-h-[32%] object-contain transition-opacity duration-150 ease-out ${
              treatmentReady && !treatmentBroken ? "opacity-100" : "opacity-0"
            } ${placed ? "" : "bottom-8 left-8 w-[52%]"}`}
            style={
              placed
                ? treatmentOverlayStyle(treatmentDisplay, { y: 8, w: 52 })
                : heroScale !== 1
                  ? { width: `calc(52% * ${heroScale})` }
                  : undefined
            }
          />
          <h2 id={titleId} className="sr-only">
            {title}
          </h2>
        </>
      ) : (
        <h2
          id={titleId}
          className="absolute inset-x-8 bottom-8 z-10 line-clamp-2 font-sans text-[32px] font-semibold leading-[1.1] tracking-[-0.01em] text-white"
        >
          {title}
        </h2>
      )}
    </div>
  );
}
