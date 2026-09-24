"use client";

import React, { useState } from "react";
import Image from "next/image";
import { Film } from "lucide-react";

export const POSTER_SIZES =
  "(max-width: 600px) 50vw, (max-width: 900px) 33vw, (max-width: 1280px) 20vw, 232px";
export const WIDE_SIZES =
  "(max-width: 600px) 70vw, (max-width: 900px) 45vw, (max-width: 1280px) 30vw, 370px";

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
      <div className={`${layout === "hero" ? "absolute inset-0" : `relative ${aspect} w-full overflow-hidden`} flex items-center justify-center bg-[#181818]`} aria-hidden="true">
        <div className="flex flex-col items-center gap-2 p-3 text-center">
          <Film className="h-6 w-6 text-[#333333]" strokeWidth={1.5} />
          <span className="line-clamp-2 font-sans text-sm font-semibold text-white">{title}</span>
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
          className={`object-cover object-[center_20%] transition-opacity duration-150 ease-out ${loaded ? "opacity-100" : "opacity-0"}`}
        />
      </div>
    );
  }

  return (
    <div className={`relative ${aspect} w-full overflow-hidden bg-[#181818]`}>
      <Image
        src={src}
        alt=""
        fill
        sizes={sizes}
        loading={eager ? "eager" : "lazy"}
        fetchPriority={eager ? "high" : "auto"}
        decoding="async"
        onLoad={() => setLoaded(true)}
        className={`object-cover object-center transition-opacity duration-150 ease-out ${loaded ? "opacity-100" : "opacity-0"} ${
          dimmed ? "brightness-[0.82] saturate-[0.55]" : ""
        }`}
      />
    </div>
  );
}
