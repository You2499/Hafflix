"use client";

import React, { useMemo, useState, useEffect, useRef } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";

interface MovieItem {
  _id: string;
  assetId: string;
  title: string;
  posterUrl: string;
  fallbackUrl?: string;
  titleTreatmentUrl?: string;
}

function MarqueePosterCard({ movie }: { movie?: MovieItem }) {
  const [loaded, setLoaded] = useState(false);
  const [src, setSrc] = useState(movie?.posterUrl ?? "");
  const imgRef = useRef<HTMLImageElement | null>(null);
  const isFallback = Boolean(movie && src && src !== movie.posterUrl);

  // Sync state if movie prop changes
  useEffect(() => {
    if (movie?.posterUrl) {
      setSrc(movie.posterUrl);
    }
  }, [movie?.posterUrl]);

  // If the browser already has the image cached/complete, reveal immediately
  useEffect(() => {
    if (imgRef.current?.complete && imgRef.current.naturalWidth > 0) {
      setLoaded(true);
    }
  }, [src]);

  return (
    <div
      aria-hidden="true"
      className="relative aspect-[2/3] w-32 sm:w-44 md:w-52 shrink-0 overflow-hidden rounded-[12px] border border-white/[0.14] border-t-white/[0.28] border-b-white/[0.06] bg-[#161616] select-none shadow-[0_22px_48px_rgba(0,0,0,0.92),0_8px_20px_rgba(0,0,0,0.65)] ring-1 ring-inset ring-white/[0.08] transform-gpu -translate-y-1 sm:-translate-y-1.5"
    >
      {/* 1. Spotlight Blurred Skeleton Base: ONLY present UNTIL image is loaded */}
      {!loaded && (
        <div className="absolute inset-0 hx-skel bg-[#1C1C1C] rounded-[12px]" />
      )}

      {/* 2. Base Poster Artwork — reveals independently the moment it loads */}
      {movie && (
        <img
          ref={imgRef}
          src={src}
          alt={movie.title}
          loading="eager"
          decoding="async"
          onLoad={() => setLoaded(true)}
          onError={() => {
            if (src !== movie.fallbackUrl && movie.fallbackUrl) {
              setSrc(movie.fallbackUrl);
            }
          }}
          className={`h-full w-full object-cover pointer-events-none transition-opacity duration-200 ease-out ${
            loaded ? "opacity-100" : "opacity-0"
          }`}
        />
      )}

      {/* 3. Fallback Scrim & Title if primary theatrical poster falls back to landscape backdrop */}
      {isFallback && loaded && (
        <>
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "linear-gradient(to top, rgba(0,0,0,0.92) 0%, rgba(0,0,0,0.55) 30%, rgba(0,0,0,0.1) 60%, transparent 100%)",
            }}
          />
          <div className="absolute inset-x-2 bottom-3 z-10 flex flex-col items-center justify-end pointer-events-none">
            {movie?.titleTreatmentUrl ? (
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
  );
}

// Fixed 6-item dummy list for consistent track length before Convex responds
const PLACEHOLDER_ITEMS: (MovieItem | undefined)[] = [
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
];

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

  // Create 5 distinct staggered rows with constant 6-item geometry (same velocity in skeleton or filled state)
  const { track1, track2, track3, track4, track5 } = useMemo(() => {
    let baseList: (MovieItem | undefined)[] =
      uniqueMovies.length > 0 ? [...uniqueMovies] : PLACEHOLDER_ITEMS;

    // Pad to 6 items so track velocity is always identical
    while (baseList.length < 6) {
      baseList = [...baseList, ...uniqueMovies];
    }
    if (baseList.length > 6) {
      baseList = baseList.slice(0, 6);
    }

    // Track 1: Standard order
    const t1 = [...baseList];
    // Track 2: Offset by 2
    const t2 = [...baseList.slice(2), ...baseList.slice(0, 2)];
    // Track 3: Offset by 4
    const t3 = [...baseList.slice(4), ...baseList.slice(0, 4)];
    // Track 4: Offset by 1
    const t4 = [...baseList.slice(1), ...baseList.slice(0, 1)];
    // Track 5: Offset by 3
    const t5 = [...baseList.slice(3), ...baseList.slice(0, 3)];

    return { track1: t1, track2: t2, track3: t3, track4: t4, track5: t5 };
  }, [uniqueMovies]);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-[#0A0A0A] select-none animate-backdrop-in will-change-[opacity]"
    >
      {/* 5 Continuous Poster Marquee Tracks — High Visibility, Naturally Hovered Layer */}
      <div className="absolute inset-x-0 -inset-y-10 sm:-inset-y-16 flex flex-col justify-center items-center gap-2.5 sm:gap-4 md:gap-5 opacity-95 brightness-[0.95] contrast-[1.1] saturate-[1.05] scale-[1.02] sm:scale-105 select-none">
        {/* Track 1: Drift Left (75s) — Top Row (covers area behind header/logo) */}
        <div className="flex shrink-0 w-max select-none py-1.5 sm:py-2">
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5 animate-marquee-left">
            {track1.map((movie, idx) => (
              <MarqueePosterCard key={`t1-a-${movie?._id ?? "placeholder"}-${idx}`} movie={movie} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5 animate-marquee-left" aria-hidden="true">
            {track1.map((movie, idx) => (
              <MarqueePosterCard key={`t1-b-${movie?._id ?? "placeholder"}-${idx}`} movie={movie} />
            ))}
          </div>
        </div>

        {/* Track 2: Drift Right (85s) — Upper-Mid Row */}
        <div className="flex shrink-0 w-max select-none py-1.5 sm:py-2">
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5 animate-marquee-right">
            {track2.map((movie, idx) => (
              <MarqueePosterCard key={`t2-a-${movie?._id ?? "placeholder"}-${idx}`} movie={movie} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5 animate-marquee-right" aria-hidden="true">
            {track2.map((movie, idx) => (
              <MarqueePosterCard key={`t2-b-${movie?._id ?? "placeholder"}-${idx}`} movie={movie} />
            ))}
          </div>
        </div>

        {/* Track 3: Drift Left (65s) — Center Row */}
        <div className="flex shrink-0 w-max select-none py-1.5 sm:py-2">
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5 animate-marquee-left-fast">
            {track3.map((movie, idx) => (
              <MarqueePosterCard key={`t3-a-${movie?._id ?? "placeholder"}-${idx}`} movie={movie} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5 animate-marquee-left-fast" aria-hidden="true">
            {track3.map((movie, idx) => (
              <MarqueePosterCard key={`t3-b-${movie?._id ?? "placeholder"}-${idx}`} movie={movie} />
            ))}
          </div>
        </div>

        {/* Track 4: Drift Right (92s) — Lower-Mid Row */}
        <div className="flex shrink-0 w-max select-none py-1.5 sm:py-2">
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5 animate-marquee-right-slow">
            {track4.map((movie, idx) => (
              <MarqueePosterCard key={`t4-a-${movie?._id ?? "placeholder"}-${idx}`} movie={movie} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5 animate-marquee-right-slow" aria-hidden="true">
            {track4.map((movie, idx) => (
              <MarqueePosterCard key={`t4-b-${movie?._id ?? "placeholder"}-${idx}`} movie={movie} />
            ))}
          </div>
        </div>

        {/* Track 5: Drift Left (80s) — Bottom Row (covers screen floor) */}
        <div className="flex shrink-0 w-max select-none py-1.5 sm:py-2">
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5 animate-marquee-left-slow">
            {track5.map((movie, idx) => (
              <MarqueePosterCard key={`t5-a-${movie?._id ?? "placeholder"}-${idx}`} movie={movie} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5 animate-marquee-left-slow" aria-hidden="true">
            {track5.map((movie, idx) => (
              <MarqueePosterCard key={`t5-b-${movie?._id ?? "placeholder"}-${idx}`} movie={movie} />
            ))}
          </div>
        </div>
      </div>

      {/* Pure Obsidian Center Vignette: Protects card readability with zero red tint */}
      <div
        className="absolute inset-0 z-10 pointer-events-none"
        style={{
          background:
            "radial-gradient(circle at center, rgba(10,10,10,0.82) 0%, rgba(10,10,10,0.58) 320px, rgba(10,10,10,0.18) 640px, rgba(10,10,10,0.48) 100%)",
        }}
      />

      {/* Top & Bottom Linear Edge Fades into Canvas Floor */}
      <div className="absolute inset-x-0 top-0 h-24 sm:h-36 z-10 bg-gradient-to-b from-[#0A0A0A] via-[#0A0A0A]/60 to-transparent" />
      <div className="absolute inset-x-0 bottom-0 h-24 sm:h-36 z-10 bg-gradient-to-t from-[#0A0A0A] via-[#0A0A0A]/60 to-transparent" />
    </div>
  );
}
