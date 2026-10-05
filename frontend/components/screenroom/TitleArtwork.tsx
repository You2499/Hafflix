"use client";

import React from "react";
import { Film } from "lucide-react";
import { SkeletonImage } from "./primitives/SkeletonImage";

export const POSTER_SIZES =
  "(max-width: 640px) 70vw, (max-width: 1024px) 35vw, 320px";
export const WIDE_SIZES =
  "(max-width: 640px) 85vw, (max-width: 1024px) 45vw, 380px";

interface TitleArtworkProps {
  src: string | null;
  title: string;
  layout: "poster" | "wide" | "hero";
  eager?: boolean;
  dimmed?: boolean;
  /** Hold the photo back until the caller is ready (treatment sync). */
  reveal?: boolean;
  onLoad?: () => void;
  onError?: () => void;
}

/**
 * CLS-safe artwork: fixed aspect, motion skeleton underneath, photo
 * crossfades on decode. Treatments layered above gate on these callbacks
 * so logo and photo always arrive together.
 */
export function TitleArtwork({ src, title, layout, eager, dimmed, reveal, onLoad, onError }: TitleArtworkProps) {
  const aspect = layout === "poster" ? "aspect-[2/3]" : layout === "wide" ? "aspect-video" : "absolute inset-0";
  const sizes = layout === "poster" ? POSTER_SIZES : layout === "wide" ? WIDE_SIZES : "100vw";

  if (!src) {
    return (
      <div
        className={`${layout === "hero" ? "absolute inset-0" : `relative ${aspect} w-full overflow-hidden`} flex items-center justify-center bg-[#141414]`}
        aria-hidden="true"
      >
        <div className="flex flex-col items-center justify-center gap-2 p-4 text-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/hafflix-logo.png"
            alt=""
            draggable={false}
            className="max-h-7 max-w-full object-contain opacity-75"
          />
        </div>
      </div>
    );
  }

  if (layout === "hero") {
    return (
      <div className="absolute inset-0">
        <SkeletonImage
          src={src}
          alt=""
          sizes={sizes}
          eager
          fetchPriority="high"
          objectPosition="object-[center_15%] sm:object-center"
          dimmed={dimmed}
          dimmedClassName="brightness-[0.75] saturate-[0.60]"
          slowFade={false}
          reveal={reveal}
          onLoad={onLoad}
          onError={onError}
        />
      </div>
    );
  }

  return (
    <div className={`relative ${aspect} w-full overflow-hidden bg-transparent`}>
      <SkeletonImage
        src={src}
        alt=""
        sizes={sizes}
        eager={eager}
        fetchPriority={eager ? "high" : "auto"}
        dimmed={dimmed}
        reveal={reveal}
        onLoad={onLoad}
        onError={onError}
      />
    </div>
  );
}
