"use client";

import React, { useMemo, useState, useEffect, useRef } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useAdaptiveTint } from "@/hooks/useAdaptiveTint";

interface MovieItem {
  _id: string;
  assetId: string;
  title: string;
  posterUrl: string;
  fallbackUrl?: string;
  titleTreatmentUrl?: string;
}

// Global cache of loaded URLs to eliminate any 1-frame skeleton flicker on re-renders
const loadedUrlCache = new Set<string>();

// Harmonic Cinema Chromatic Spectrum Anchors guaranteeing vibrant multi-chromatic ambiance
const CINEMA_FIELD_SPECTRUM = {
  sapphire: "rgb(24, 119, 242)",  // Electric Sapphire (Cool blue)
  amber: "rgb(245, 158, 11)",     // Radiant Golden Amber (Warm gold)
  crimson: "rgb(229, 9, 20)",     // Signature Hafflix Crimson (Brand core)
  emerald: "rgb(16, 185, 129)",   // Luminous Emerald (Aqua/Teal)
  violet: "rgb(168, 85, 247)",    // Mystic Violet (Orchid/Purple)
};

function parseRgbHue(rgbStr: string): number | null {
  const m = rgbStr.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
  if (!m) return null;
  const r = parseInt(m[1], 10) / 255;
  const g = parseInt(m[2], 10) / 255;
  const b = parseInt(m[3], 10) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return Math.round(h * 360);
}

function toRgba(rgbStr: string, alpha: number): string {
  const m = rgbStr.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
  if (!m) return rgbStr;
  return `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${alpha})`;
}

const MarqueePosterCard = React.memo(function MarqueePosterCard({ movie }: { movie?: MovieItem }) {
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const displaySrc = fallbackUrl || movie?.posterUrl || null;
  const isFallback = Boolean(movie && fallbackUrl && fallbackUrl !== movie.posterUrl);

  const [loaded, setLoaded] = useState(() =>
    Boolean(displaySrc && loadedUrlCache.has(displaySrc))
  );

  // Sync state if movie prop changes
  useEffect(() => {
    setFallbackUrl(null);
    if (movie?.posterUrl) {
      if (loadedUrlCache.has(movie.posterUrl)) {
        setLoaded(true);
      } else {
        setLoaded(false);
      }
    } else {
      setLoaded(false);
    }
  }, [movie?.posterUrl]);

  // If the browser already has the image cached/complete in memory, reveal immediately
  useEffect(() => {
    if (imgRef.current?.complete && imgRef.current.naturalWidth > 0) {
      if (displaySrc) loadedUrlCache.add(displaySrc);
      setLoaded(true);
    }
  }, [displaySrc]);

  return (
    <div
      aria-hidden="true"
      className="relative aspect-[2/3] w-32 sm:w-44 md:w-52 shrink-0 select-none"
      style={{ contain: "layout paint" }}
    >
      {/* Elevated Physical Poster Card Plaque — Hardware-accelerated, crisp single shadow, uniform perimeter border */}
      <div
        className="relative h-full w-full overflow-hidden rounded-[12px] border border-white/[0.12] bg-[#161616] shadow-[0_12px_28px_rgba(0,0,0,0.85)]"
        style={{
          isolation: "isolate",
          transform: "translateZ(0)",
          WebkitMaskImage: "-webkit-radial-gradient(white, black)",
        }}
      >
        {/* Specular Top Rim Light (Inner Highlight) — perfectly uniform around corners */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/20 to-transparent z-10" />

        {/* Spotlight Blurred Skeleton Base: Dissolves out cleanly once image loads */}
        <div
          className={`absolute inset-0 hx-skel bg-[#1C1C1C] rounded-[11px] pointer-events-none transition-opacity duration-500 ease-out ${
            loaded ? "opacity-0" : "opacity-100"
          }`}
        />

        {/* Base Poster Artwork — reveals with silk-smooth cross-dissolve over the skeleton */}
        {movie && displaySrc && (
          <img
            ref={imgRef}
            src={displaySrc}
            alt={movie.title}
            loading="eager"
            decoding="async"
            onLoad={() => {
              if (displaySrc) loadedUrlCache.add(displaySrc);
              setLoaded(true);
            }}
            onError={() => {
              if (movie.fallbackUrl && displaySrc !== movie.fallbackUrl) {
                setFallbackUrl(movie.fallbackUrl);
              }
            }}
            className={`absolute inset-0 h-full w-full object-cover rounded-[11px] pointer-events-none transition-opacity duration-500 ease-out ${
              loaded ? "opacity-100" : "opacity-0"
            }`}
          />
        )}

        {/* Fallback Scrim & Title if primary theatrical poster falls back to landscape backdrop */}
        {isFallback && loaded && (
          <>
            <div
              className="pointer-events-none absolute inset-0 rounded-[11px]"
              style={{
                background:
                  "linear-gradient(to top, rgba(0,0,0,0.92) 0%, rgba(0,0,0,0.55) 30%, rgba(0,0,0,0.1) 60%, transparent 100%)",
              }}
            />
            <div className="absolute inset-x-2 bottom-3 z-10 flex flex-col items-center justify-end pointer-events-none">
              {movie?.titleTreatmentUrl && movie.titleTreatmentUrl.trim() !== "" ? (
                <img
                  src={movie.titleTreatmentUrl}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="max-h-10 sm:max-h-12 w-auto max-w-[90%] object-contain drop-shadow-[0_2px_8px_rgba(0,0,0,0.95)]"
                />
              ) : (
                <span className="font-sans text-[11px] sm:text-xs font-bold uppercase tracking-wider text-white text-center line-clamp-2 px-1 drop-shadow-[0_2px_4px_rgba(0,0,0,0.95)]">
                  {movie?.title}
                </span>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
});

// 10-item dummy list for consistent wide track geometry before Convex responds
const PLACEHOLDER_ITEMS: (MovieItem | undefined)[] = Array(10).fill(undefined);

interface CinematicBackdropProps {
  isLogout?: boolean;
}

export function CinematicBackdrop({ isLogout = false }: CinematicBackdropProps) {
  const publishedMovies = useQuery(api.movies.listPublished);

  // Filter movies and map directly to official title-treatment-source.webp vertical posters
  const uniqueMovies = useMemo(() => {
    if (!publishedMovies || publishedMovies.length === 0) return [];
    const seen = new Set<string>();
    const list: MovieItem[] = [];

    for (const m of publishedMovies) {
      if (!seen.has(m.title.toLowerCase())) {
        seen.add(m.title.toLowerCase());
        list.push({
          _id: m._id,
          assetId: m.assetId,
          title: m.title,
          posterUrl: `/media/${m.assetId}/title-treatment-source.webp`,
          fallbackUrl: m.posterUrl || `/media/${m.assetId}/poster_custom.webp`,
          titleTreatmentUrl: `/media/${m.assetId}/title-treatment.png`,
        });
      }
    }
    return list;
  }, [publishedMovies]);

  // Sample catalog movie tints to dynamically project into corresponding chromatic fields
  const poster0 = uniqueMovies[0]?.posterUrl ?? null;
  const poster1 = uniqueMovies[1]?.posterUrl ?? null;
  const poster2 = uniqueMovies[2]?.posterUrl ?? null;
  const poster3 = uniqueMovies[3]?.posterUrl ?? null;

  const tint0 = useAdaptiveTint(poster0);
  const tint1 = useAdaptiveTint(poster1);
  const tint2 = useAdaptiveTint(poster2);
  const tint3 = useAdaptiveTint(poster3);

  const zoneColors = useMemo(() => {
    let sapphire = CINEMA_FIELD_SPECTRUM.sapphire;
    let amber = CINEMA_FIELD_SPECTRUM.amber;
    let crimson = CINEMA_FIELD_SPECTRUM.crimson;
    let emerald = CINEMA_FIELD_SPECTRUM.emerald;
    let violet = CINEMA_FIELD_SPECTRUM.violet;

    const availableTints = [tint0, tint1, tint2, tint3].filter(Boolean) as string[];
    let warmAssigned = false;
    let coolAssigned = false;
    let greenAssigned = false;
    let purpleAssigned = false;

    for (const t of availableTints) {
      const hue = parseRgbHue(t);
      if (hue === null) continue;

      if (hue >= 15 && hue <= 65 && !warmAssigned) {
        amber = t;
        warmAssigned = true;
      } else if (hue >= 180 && hue <= 260 && !coolAssigned) {
        sapphire = t;
        coolAssigned = true;
      } else if (hue >= 75 && hue <= 175 && !greenAssigned) {
        emerald = t;
        greenAssigned = true;
      } else if (hue >= 265 && hue <= 340 && !purpleAssigned) {
        violet = t;
        purpleAssigned = true;
      } else if (hue < 15 || hue > 340) {
        crimson = t;
      }
    }

    return { sapphire, amber, crimson, emerald, violet };
  }, [tint0, tint1, tint2, tint3]);

  const isBaseWashVisible = uniqueMovies.length > 0;

  // Create 5 distinct staggered rows with constant 10-item geometry (identical velocity in skeleton or filled state)
  const { track1, track2, track3, track4, track5 } = useMemo(() => {
    let baseList: (MovieItem | undefined)[] =
      uniqueMovies.length > 0 ? [...uniqueMovies] : PLACEHOLDER_ITEMS;

    // Pad to 10 items so track width is generous across all screens and loops seamlessly
    while (baseList.length < 10) {
      baseList = [...baseList, ...uniqueMovies];
    }
    if (baseList.length > 10) {
      baseList = baseList.slice(0, 10);
    }

    // Track 1: Standard order (offset 0)
    const t1 = [...baseList];
    // Track 2: Offset by 3
    const t2 = [...baseList.slice(3), ...baseList.slice(0, 3)];
    // Track 3: Offset by 6
    const t3 = [...baseList.slice(6), ...baseList.slice(0, 6)];
    // Track 4: Offset by 2
    const t4 = [...baseList.slice(2), ...baseList.slice(0, 2)];
    // Track 5: Offset by 5
    const t5 = [...baseList.slice(5), ...baseList.slice(0, 5)];

    return { track1: t1, track2: t2, track3: t3, track4: t4, track5: t5 };
  }, [uniqueMovies]);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-[#0A0A0A] select-none"
    >
      {/* 1. Base Background Multi-Chromatic Ambient Tapestry — 120fps hardware-native radial tapestry */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
      >
        <div
          className={`absolute inset-0 transition-opacity duration-1000 ease-out ${
            isBaseWashVisible ? "opacity-100" : "opacity-0"
          }`}
          style={{
            background: [
              `radial-gradient(circle at 14% 18%, ${toRgba(zoneColors.sapphire, 0.55)} 0%, ${toRgba(zoneColors.sapphire, 0.18)} 40%, transparent 70%)`,
              `radial-gradient(circle at 86% 18%, ${toRgba(zoneColors.amber, 0.55)} 0%, ${toRgba(zoneColors.amber, 0.18)} 40%, transparent 70%)`,
              `radial-gradient(circle at 50% 50%, ${toRgba(zoneColors.crimson, 0.45)} 0%, ${toRgba(zoneColors.crimson, 0.20)} 40%, transparent 75%)`,
              `radial-gradient(circle at 16% 82%, ${toRgba(zoneColors.emerald, 0.50)} 0%, ${toRgba(zoneColors.emerald, 0.16)} 40%, transparent 70%)`,
              `radial-gradient(circle at 84% 82%, ${toRgba(zoneColors.violet, 0.55)} 0%, ${toRgba(zoneColors.violet, 0.18)} 40%, transparent 70%)`,
            ].join(", "),
            transform: "translateZ(0)",
          }}
        />
      </div>

      {/* 5 Continuous Poster Marquee Tracks — Hardware Isolated Compositor Plane, Zero Layout Reflow */}
      <div
        className="absolute inset-x-0 -inset-y-10 sm:-inset-y-16 flex flex-col justify-center items-center gap-2.5 sm:gap-4 md:gap-5 opacity-100 select-none"
        style={{ contain: "layout paint" }}
      >
        {/* Track 1: Drift Left (72s) — Top Row */}
        <div className="flex shrink-0 w-max select-none py-1.5 sm:py-2 animate-marquee-track-1">
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5">
            {track1.map((movie, idx) => (
              <MarqueePosterCard key={`t1-a-slot-${idx}`} movie={movie} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track1.map((movie, idx) => (
              <MarqueePosterCard key={`t1-b-slot-${idx}`} movie={movie} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track1.map((movie, idx) => (
              <MarqueePosterCard key={`t1-c-slot-${idx}`} movie={movie} />
            ))}
          </div>
        </div>

        {/* Track 2: Drift Right (88s) — Upper-Mid Row */}
        <div className="flex shrink-0 w-max select-none py-1.5 sm:py-2 animate-marquee-track-2">
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5">
            {track2.map((movie, idx) => (
              <MarqueePosterCard key={`t2-a-slot-${idx}`} movie={movie} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track2.map((movie, idx) => (
              <MarqueePosterCard key={`t2-b-slot-${idx}`} movie={movie} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track2.map((movie, idx) => (
              <MarqueePosterCard key={`t2-c-slot-${idx}`} movie={movie} />
            ))}
          </div>
        </div>

        {/* Track 3: Drift Left (58s) — Center Row */}
        <div className="flex shrink-0 w-max select-none py-1.5 sm:py-2 animate-marquee-track-3">
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5">
            {track3.map((movie, idx) => (
              <MarqueePosterCard key={`t3-a-slot-${idx}`} movie={movie} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track3.map((movie, idx) => (
              <MarqueePosterCard key={`t3-b-slot-${idx}`} movie={movie} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track3.map((movie, idx) => (
              <MarqueePosterCard key={`t3-c-slot-${idx}`} movie={movie} />
            ))}
          </div>
        </div>

        {/* Track 4: Drift Right (104s) — Lower-Mid Row */}
        <div className="flex shrink-0 w-max select-none py-1.5 sm:py-2 animate-marquee-track-4">
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5">
            {track4.map((movie, idx) => (
              <MarqueePosterCard key={`t4-a-slot-${idx}`} movie={movie} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track4.map((movie, idx) => (
              <MarqueePosterCard key={`t4-b-slot-${idx}`} movie={movie} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track4.map((movie, idx) => (
              <MarqueePosterCard key={`t4-c-slot-${idx}`} movie={movie} />
            ))}
          </div>
        </div>

        {/* Track 5: Drift Left (82s) — Bottom Row */}
        <div className="flex shrink-0 w-max select-none py-1.5 sm:py-2 animate-marquee-track-5">
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5">
            {track5.map((movie, idx) => (
              <MarqueePosterCard key={`t5-a-slot-${idx}`} movie={movie} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track5.map((movie, idx) => (
              <MarqueePosterCard key={`t5-b-slot-${idx}`} movie={movie} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track5.map((movie, idx) => (
              <MarqueePosterCard key={`t5-c-slot-${idx}`} movie={movie} />
            ))}
          </div>
        </div>
      </div>

      {/* Cinematic Center Vignette: Balances auth card contrast while letting ambient light breathe */}
      <div
        className="absolute inset-0 z-10 pointer-events-none"
        style={{
          background:
            "radial-gradient(circle at center, rgba(10,10,10,0.40) 0%, rgba(10,10,10,0.18) 360px, rgba(10,10,10,0.32) 720px, rgba(10,10,10,0.65) 100%)",
        }}
      />

      {/* Top & Bottom Linear Edge Fades into Canvas Floor */}
      <div className="absolute inset-x-0 top-0 h-24 sm:h-36 z-10 bg-gradient-to-b from-[#0A0A0A] via-[#0A0A0A]/50 to-transparent" />
      <div className="absolute inset-x-0 bottom-0 h-24 sm:h-36 z-10 bg-gradient-to-t from-[#0A0A0A] via-[#0A0A0A]/50 to-transparent" />
    </div>
  );
}
