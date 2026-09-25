"use client";

import React, { useState } from "react";
import Image from "next/image";
import { Film } from "lucide-react";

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
}

/** CLS-safe artwork: fixed aspect, opacity fade on load, Film fallback. */
export function TitleArtwork({ src, title, layout, eager, dimmed }: TitleArtworkProps) {
  const [loaded, setLoaded] = useState(false);
  const aspect = layout === "poster" ? "aspect-[2/3]" : layout === "wide" ? "aspect-video" : "absolute inset-0";
  const sizes = layout === "poster" ? POSTER_SIZES : layout === "wide" ? WIDE_SIZES : "100vw";

  if (!src) {
    return (
      <div
        className={`${layout === "hero" ? "absolute inset-0" : `relative ${aspect} w-full overflow-hidden`} flex items-center justify-center bg-[#141414]`}
        aria-hidden="true"
      >
        <div className="flex flex-col items-center gap-2 p-3 text-center">
          <Film className="h-6 w-6 text-[#333333]" strokeWidth={1.5} />
          <span className="line-clamp-2 font-sans text-sm font-semibold text-white/80">{title}</span>
        </div>
      </div>
    );
  }

  if (layout === "hero") {
    return (
      <div className="absolute inset-0">
        <Image
          src={src}
          alt=""
          fill
          sizes={sizes}
          loading="eager"
          fetchPriority="high"
          decoding="async"
          onLoad={() => setLoaded(true)}
          className={`object-cover object-[center_15%] sm:object-center transition-opacity duration-150 ease-out ${
            loaded ? "opacity-100" : "opacity-0"
          } ${dimmed ? "brightness-[0.75] saturate-[0.60]" : ""}`}
        />
      </div>
    );
  }

  return (
    <div className={`relative ${aspect} w-full overflow-hidden bg-[#141414]`}>
      <Image
        src={src}
        alt=""
        fill
        sizes={sizes}
        loading={eager ? "eager" : "lazy"}
        fetchPriority={eager ? "high" : "auto"}
        decoding="async"
        onLoad={() => setLoaded(true)}
        className={`object-cover object-center transition-opacity duration-150 ease-out ${
          loaded ? "opacity-100" : "opacity-0"
        } ${dimmed ? "brightness-[0.70] saturate-[0.60]" : ""}`}
      />
    </div>
  );
}
