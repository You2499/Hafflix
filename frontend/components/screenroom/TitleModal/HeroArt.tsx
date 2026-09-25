"use client";

import React, { useState } from "react";
import Image from "next/image";
import { Film, X } from "lucide-react";

interface HeroArtProps {
  src: string | null;
  title: string;
  dimmed?: boolean;
  onClose?: () => void;
}

/**
 * L2 Modal Hero Header:
 * - Cover backdrop artwork with subtle bottom darkening wash
 * - Responsive height (200px on mobile, 260px on tablet/iPad, 320px on desktop)
 * - 40px circular close button (button-icon-circular)
 */
export function HeroArt({
  src,
  title,
  dimmed,
  onClose,
}: HeroArtProps) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const showArt = !!src && !failed;

  return (
    <div className="relative h-[240px] sm:h-[300px] md:h-[360px] w-full shrink-0 overflow-hidden bg-[#0A0A0A]">
      {/* 40px Circular Close Button anchored Top-Right */}
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label={`Close details for ${title}`}
          className="sr-focusable absolute right-4 sm:right-5 top-4 sm:top-5 z-30 flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-black/60 text-white shadow-xl transition-all duration-150 ease-out hover:bg-white hover:text-black active:bg-white/80"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      )}

      {/* Backdrop Artwork */}
      {showArt ? (
        <Image
          src={src as string}
          alt=""
          fill
          sizes="(max-width: 640px) 100vw, (max-width: 1024px) 90vw, 900px"
          loading="eager"
          decoding="async"
          draggable={false}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className={`object-cover object-center transition-opacity duration-150 ease-out ${
            loaded ? "opacity-100" : "opacity-0"
          } ${dimmed ? "brightness-[0.6] saturate-[0.6]" : ""}`}
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center bg-[#141414]" aria-hidden="true">
          <Film className="h-14 w-14 text-[#333333]" strokeWidth={1.25} />
        </div>
      )}

      {/* Subtle linear darkening veil toward the bottom */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-48 sm:h-52 md:h-60 bg-gradient-to-t from-[#141414] via-[#141414]/70 to-transparent"
      />
    </div>
  );
}
