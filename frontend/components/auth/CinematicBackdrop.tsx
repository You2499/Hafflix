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

function MarqueePosterCard({ movie }: { movie?: MovieItem }) {
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const displaySrc = fallbackUrl || movie?.posterUrl || null;
  const isFallback = Boolean(movie && fallbackUrl && fallbackUrl !== movie.posterUrl);
  const tint = useAdaptiveTint(movie?.posterUrl ?? null);

  const [imageLoaded, setImageLoaded] = useState(() =>
    Boolean(displaySrc && loadedUrlCache.has(displaySrc))
  );
  const [tintTimedOut, setTintTimedOut] = useState(false);

  // Sync state if movie prop changes
  useEffect(() => {
    setFallbackUrl(null);
    setTintTimedOut(false);
    if (movie?.posterUrl) {
      if (loadedUrlCache.has(movie.posterUrl)) {
        setImageLoaded(true);
      } else {
        setImageLoaded(false);
      }
    } else {
      setImageLoaded(false);
    }
  }, [movie?.posterUrl]);

  // If the browser already has the image cached/complete in memory, mark image loaded
  useEffect(() => {
    if (imgRef.current?.complete && imgRef.current.naturalWidth > 0) {
      if (displaySrc) loadedUrlCache.add(displaySrc);
      setImageLoaded(true);
    }
  }, [displaySrc]);

  // Safety fallback: if image loaded but tint takes longer than 1.8s, allow reveal with brand fallback
  useEffect(() => {
    if (imageLoaded && !tint) {
      const timer = setTimeout(() => {
        setTintTimedOut(true);
      }, 1800);
      return () => clearTimeout(timer);
    }
  }, [imageLoaded, tint]);

  const effectiveTint = tint || (tintTimedOut ? "rgb(250, 26, 18)" : null);

  // LOCKSTEP REQUIREMENT: Reveal occurs IF AND ONLY IF both the image has loaded AND tint is ready.
  // The skeleton loading CSS stays at 100% opacity until both are ready.
  const isReady = Boolean(movie && displaySrc && imageLoaded && effectiveTint);

  return (
    <div
      aria-hidden="true"
      className="relative aspect-[2/3] w-32 sm:w-44 md:w-52 shrink-0 select-none transform-gpu -translate-y-1 sm:-translate-y-1.5"
    >
      {/* 1. Emitted Atmospheric Color Bloom — Projects wide ambient light into background floor in lockstep with image */}
      {effectiveTint && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute -inset-14 sm:-inset-20 -z-10 rounded-full transition-opacity duration-700 ease-out will-change-[opacity,transform] ${
            isReady ? "opacity-55 sm:opacity-65" : "opacity-0"
          }`}
          style={{
            background: `radial-gradient(circle, ${effectiveTint} 0%, ${effectiveTint} 35%, transparent 75%)`,
            filter: "blur(40px)",
            transform: "translateZ(0)",
          }}
        />
      )}

      {/* 2. Elevated Physical Poster Card Plaque */}
      <div className="relative h-full w-full overflow-hidden rounded-[12px] border border-white/[0.14] border-t-white/[0.28] border-b-white/[0.06] bg-[#161616] shadow-[0_22px_48px_rgba(0,0,0,0.92),0_8px_20px_rgba(0,0,0,0.65)] ring-1 ring-inset ring-white/[0.08]">
        {/* Spotlight Blurred Skeleton Base: Dissolves out ONLY when both image & tint are ready */}
        <div
          className={`absolute inset-0 hx-skel bg-[#1C1C1C] rounded-[12px] pointer-events-none transition-opacity duration-500 ease-out ${
            isReady ? "opacity-0" : "opacity-100"
          }`}
        />

        {/* Base Poster Artwork — reveals with silk-smooth cross-dissolve in lockstep with tint */}
        {movie && displaySrc && (
          <img
            ref={imgRef}
            src={displaySrc}
            alt={movie.title}
            loading="eager"
            decoding="async"
            onLoad={() => {
              if (displaySrc) loadedUrlCache.add(displaySrc);
              setImageLoaded(true);
            }}
            onError={() => {
              if (movie.fallbackUrl && displaySrc !== movie.fallbackUrl) {
                setFallbackUrl(movie.fallbackUrl);
              }
            }}
            className={`absolute inset-0 h-full w-full object-cover pointer-events-none transition-opacity duration-500 ease-out ${
              isReady ? "opacity-100" : "opacity-0"
            }`}
          />
        )}

        {/* Fallback Scrim & Title if primary theatrical poster falls back to landscape backdrop */}
        {isFallback && isReady && (
          <>
            <div
              className="pointer-events-none absolute inset-0"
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
}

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

  // Sample catalog movie tints to project onto the base background floor
  const primaryPoster = uniqueMovies[0]?.posterUrl ?? null;
  const secondaryPoster = uniqueMovies[1]?.posterUrl ?? null;
  const tertiaryPoster = uniqueMovies[2]?.posterUrl ?? null;

  const primaryTint = useAdaptiveTint(primaryPoster);
  const secondaryTint = useAdaptiveTint(secondaryPoster);
  const tertiaryTint = useAdaptiveTint(tertiaryPoster);

  const brandWashCore = "rgb(250, 26, 18)";
  const isBaseWashVisible = Boolean(uniqueMovies.length > 0 && (primaryTint || secondaryTint));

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
      className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-[#0A0A0A] select-none animate-backdrop-in will-change-[opacity]"
    >
      {/* 1. Base Background Ambient Wash Floor — Spotlight-grade expansive atmospheric bloom */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
      >
        {/* Primary Ambient Bloom: Diffusion curve matching Spotlight / ProfileSelector */}
        <div
          className="absolute inset-0 transition-opacity duration-700 ease-out"
          style={{
            backgroundColor: primaryTint || brandWashCore,
            opacity: isBaseWashVisible ? 0.65 : 0,
            maskImage:
              "radial-gradient(130% 95% at 50% 50%, black 0%, rgba(0,0,0,0.45) 45%, transparent 78%)",
            WebkitMaskImage:
              "radial-gradient(130% 95% at 50% 50%, black 0%, rgba(0,0,0,0.45) 45%, transparent 78%)",
          }}
        />

        {/* Secondary Clashing Chromatic Atmospheric Bloom (Upper-Left field) */}
        {secondaryTint && (
          <div
            className="absolute -top-[15%] -left-[15%] w-[90vw] h-[90vh] rounded-full transition-opacity duration-700 ease-out"
            style={{
              background: `radial-gradient(circle at center, ${secondaryTint} 0%, transparent 68%)`,
              opacity: isBaseWashVisible ? 0.45 : 0,
              filter: "blur(64px)",
              transform: "translateZ(0)",
            }}
          />
        )}

        {/* Tertiary Clashing Chromatic Atmospheric Bloom (Lower-Right field) */}
        {tertiaryTint && (
          <div
            className="absolute -bottom-[15%] -right-[15%] w-[90vw] h-[90vh] rounded-full transition-opacity duration-700 ease-out"
            style={{
              background: `radial-gradient(circle at center, ${tertiaryTint} 0%, transparent 68%)`,
              opacity: isBaseWashVisible ? 0.45 : 0,
              filter: "blur(64px)",
              transform: "translateZ(0)",
            }}
          />
        )}
      </div>

      {/* 5 Continuous Poster Marquee Tracks — Complete Edge-to-Edge Coverage, Zero Empty Slots */}
      <div className="absolute inset-x-0 -inset-y-10 sm:-inset-y-16 flex flex-col justify-center items-center gap-2.5 sm:gap-4 md:gap-5 opacity-95 brightness-[0.95] contrast-[1.1] saturate-[1.05] scale-[1.02] sm:scale-105 select-none">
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
