"use client";

import React, { useMemo, useState, useEffect } from "react";
import { useQuery, useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import {
  getCachedTint,
  setCachedTint,
  extractTintFromImage,
} from "@/hooks/useAdaptiveTint";

interface MovieItem {
  _id: string;
  assetId: string;
  title: string;
  posterUrl: string;
  fallbackUrl?: string;
  titleTreatmentUrl?: string;
  posterTint?: string;
  tintColor?: string;
}

// Global caches across mounts / sessions so returning from logout is 100% warm & instant
const loadedUrlCache = new Set<string>();
const validatedPosterSrcCache = new Map<string, string>();
let cachedUniqueMovies: MovieItem[] = [];
let cachedPosterTints: string[] = [];
let globalBackdropReady = false;

function toRgba(rgbStr: string, alpha: number): string {
  const m = rgbStr.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
  if (!m) return rgbStr;
  return `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${alpha})`;
}

function preloadAndDecode(src: string): Promise<HTMLImageElement | null> {
  if (!src || typeof src !== "string" || src.trim().length === 0) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => {
      loadedUrlCache.add(src);
      if ("decode" in img) {
        img.decode().then(() => resolve(img)).catch(() => resolve(img));
      } else {
        resolve(img);
      }
    };
    img.onerror = () => {
      resolve(null);
    };
    img.src = src;
  });
}

async function resolveMovieAssets(movie: MovieItem): Promise<{ src: string; tint: string | null }> {
  const sourceTint = movie.posterTint || movie.tintColor;

  // If Convex already provided posterTint, cache it immediately
  if (sourceTint) {
    setCachedTint(movie.posterUrl, sourceTint);
  }

  // Check if we already have a validated working src and tint in cache
  const cachedSrc = validatedPosterSrcCache.get(movie._id);
  if (cachedSrc) {
    const cachedTint = sourceTint || getCachedTint(cachedSrc);
    return { src: cachedSrc, tint: cachedTint };
  }

  // 1. Try primary theatrical poster
  const primaryImg = await preloadAndDecode(movie.posterUrl);
  if (primaryImg) {
    validatedPosterSrcCache.set(movie._id, movie.posterUrl);
    let tint = sourceTint || getCachedTint(movie.posterUrl);
    if (!tint) {
      tint = extractTintFromImage(primaryImg);
      if (tint) setCachedTint(movie.posterUrl, tint);
    }
    return { src: movie.posterUrl, tint };
  }

  // 2. Try fallback poster if primary fails
  if (movie.fallbackUrl && movie.fallbackUrl !== movie.posterUrl) {
    const fallbackImg = await preloadAndDecode(movie.fallbackUrl);
    if (fallbackImg) {
      validatedPosterSrcCache.set(movie._id, movie.fallbackUrl);
      let tint = sourceTint || getCachedTint(movie.fallbackUrl);
      if (!tint) {
        tint = extractTintFromImage(fallbackImg);
        if (tint) setCachedTint(movie.fallbackUrl, tint);
      }
      return { src: movie.fallbackUrl, tint };
    }
  }

  // 3. Fallback
  validatedPosterSrcCache.set(movie._id, movie.posterUrl);
  return { src: movie.posterUrl, tint: sourceTint || null };
}

interface MarqueePosterCardProps {
  movie?: MovieItem;
  isReady: boolean;
}

const MarqueePosterCard = React.memo(function MarqueePosterCard({
  movie,
  isReady,
}: MarqueePosterCardProps) {
  const displaySrc =
    (movie && (validatedPosterSrcCache.get(movie._id) || movie.posterUrl)) || null;
  const isFallback = Boolean(movie && displaySrc && displaySrc !== movie.posterUrl);
  const hasValidSrc = Boolean(
    displaySrc && typeof displaySrc === "string" && displaySrc.trim().length > 0
  );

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

        {/* Spotlight Blurred Skeleton Base: Dissolves out simultaneously across all cards */}
        <div
          className={`absolute inset-0 hx-skel bg-[#1C1C1C] rounded-[11px] pointer-events-none transition-opacity duration-700 ease-out ${
            isReady ? "opacity-0" : "opacity-100"
          }`}
        />

        {/* Base Poster Artwork — reveals in lockstep with all other cards and the ambient floor */}
        {hasValidSrc && (
          <img
            src={displaySrc!}
            alt={movie?.title || ""}
            loading="eager"
            decoding="async"
            className={`absolute inset-0 h-full w-full object-cover rounded-[11px] pointer-events-none transition-opacity duration-700 ease-out ${
              isReady ? "opacity-100" : "opacity-0"
            }`}
          />
        )}

        {/* Fallback Scrim & Title if primary theatrical poster falls back to landscape backdrop */}
        {isFallback && isReady && (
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

export function CinematicBackdrop({ isLogout: _isLogout = false }: CinematicBackdropProps) {
  const publishedMovies = useQuery(api.movies.listPublished);
  const updateMovieTintsMutation = useMutation(api.movies.updateMovieTints);

  // Filter movies and map directly to official title-treatment-source.webp vertical posters
  const uniqueMovies = useMemo(() => {
    if (publishedMovies && publishedMovies.length > 0) {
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
            titleTreatmentUrl: m.titleTreatmentUrl || `/media/${m.assetId}/title-treatment.png`,
            posterTint: m.posterTint || m.tintColor,
            tintColor: m.posterTint || m.tintColor,
          });
        }
      }
      cachedUniqueMovies = list;
      return list;
    }

    // Returning from session / logout: use warmed cached list immediately to prevent 1-frame skeleton flicker
    if (cachedUniqueMovies.length > 0) {
      return cachedUniqueMovies;
    }

    return [];
  }, [publishedMovies]);

  // Synchronized Readiness Barrier:
  // Starts true if we already warmed all assets in this session (e.g. on logout or re-entry)
  const [isBackdropReady, setIsBackdropReady] = useState(() => globalBackdropReady);
  const [posterTints, setPosterTints] = useState<string[]>(() => cachedPosterTints);

  useEffect(() => {
    if (uniqueMovies.length === 0) return;

    // Fast-path: if already globally ready and tints exist, ensure local state is synced
    if (globalBackdropReady && cachedPosterTints.length > 0) {
      setIsBackdropReady(true);
      setPosterTints(cachedPosterTints);
      return;
    }

    let cancelled = false;

    // Safety timeout: 2.5s maximum so slow connections or missing assets never hang indefinitely
    const timeoutId = setTimeout(() => {
      if (!cancelled && !globalBackdropReady) {
        globalBackdropReady = true;
        setIsBackdropReady(true);
      }
    }, 2500);

    // Parallel preload & tint extraction across all unique posters in the library
    Promise.all(uniqueMovies.map(resolveMovieAssets)).then((results) => {
      if (cancelled) return;
      clearTimeout(timeoutId);

      const validTints = results.map((r) => r.tint).filter(Boolean) as string[];
      if (validTints.length > 0) {
        cachedPosterTints = validTints;
        setPosterTints(validTints);
      }

      // Seed Convex with newly extracted tints so future visits have 0ms latency
      results.forEach((res, idx) => {
        const movie = uniqueMovies[idx];
        if (movie && (!movie.posterTint || !movie.tintColor) && res.tint) {
          updateMovieTintsMutation({
            assetId: movie.assetId,
            posterTint: res.tint,
          }).catch(() => {});
        }
      });

      globalBackdropReady = true;
      cachedUniqueMovies = uniqueMovies;
      setIsBackdropReady(true);
    });

    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
    };
  }, [uniqueMovies, updateMovieTintsMutation]);

  const zoneColors = useMemo(() => {
    if (posterTints.length === 0) return null;

    const n = posterTints.length;
    // Map whatever movie posters exist into the 5 atmospheric floor zones
    return {
      topLeft: posterTints[0],
      topRight: posterTints[1 % n],
      center: posterTints[n > 2 ? 2 % n : 0],
      bottomLeft: posterTints[n > 3 ? 3 % n : 0],
      bottomRight: posterTints[n > 4 ? 4 % n : (1 % n)],
    };
  }, [posterTints]);

  // Create 5 distinct staggered rows with constant 10-item geometry (identical velocity in skeleton or filled state)
  const { track1, track2, track3, track4, track5 } = useMemo(() => {
    let baseList: (MovieItem | undefined)[] =
      uniqueMovies.length > 0 ? [...uniqueMovies] : PLACEHOLDER_ITEMS;

    // Pad to 10 items so track width is generous across all screens and loops seamlessly
    if (uniqueMovies.length > 0) {
      while (baseList.length < 10) {
        baseList = [...baseList, ...uniqueMovies];
      }
      if (baseList.length > 10) {
        baseList = baseList.slice(0, 10);
      }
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
      {/* 1. Base Background Multi-Chromatic Ambient Tapestry — 100% sampled from movie posters */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
      >
        {zoneColors && (
          <div
            className={`absolute inset-0 transition-opacity duration-700 ease-out ${
              isBackdropReady ? "opacity-100" : "opacity-0"
            }`}
            style={{
              background: [
                `radial-gradient(circle at 14% 18%, ${toRgba(zoneColors.topLeft, 0.55)} 0%, ${toRgba(zoneColors.topLeft, 0.16)} 40%, transparent 70%)`,
                `radial-gradient(circle at 86% 18%, ${toRgba(zoneColors.topRight, 0.55)} 0%, ${toRgba(zoneColors.topRight, 0.16)} 40%, transparent 70%)`,
                `radial-gradient(circle at 50% 50%, ${toRgba(zoneColors.center, 0.45)} 0%, ${toRgba(zoneColors.center, 0.18)} 40%, transparent 75%)`,
                `radial-gradient(circle at 16% 82%, ${toRgba(zoneColors.bottomLeft, 0.50)} 0%, ${toRgba(zoneColors.bottomLeft, 0.16)} 40%, transparent 70%)`,
                `radial-gradient(circle at 84% 82%, ${toRgba(zoneColors.bottomRight, 0.55)} 0%, ${toRgba(zoneColors.bottomRight, 0.16)} 40%, transparent 70%)`,
              ].join(", "),
              transform: "translateZ(0)",
            }}
          />
        )}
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
              <MarqueePosterCard key={`t1-a-slot-${idx}`} movie={movie} isReady={isBackdropReady} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track1.map((movie, idx) => (
              <MarqueePosterCard key={`t1-b-slot-${idx}`} movie={movie} isReady={isBackdropReady} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track1.map((movie, idx) => (
              <MarqueePosterCard key={`t1-c-slot-${idx}`} movie={movie} isReady={isBackdropReady} />
            ))}
          </div>
        </div>

        {/* Track 2: Drift Right (88s) — Upper-Mid Row */}
        <div className="flex shrink-0 w-max select-none py-1.5 sm:py-2 animate-marquee-track-2">
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5">
            {track2.map((movie, idx) => (
              <MarqueePosterCard key={`t2-a-slot-${idx}`} movie={movie} isReady={isBackdropReady} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track2.map((movie, idx) => (
              <MarqueePosterCard key={`t2-b-slot-${idx}`} movie={movie} isReady={isBackdropReady} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track2.map((movie, idx) => (
              <MarqueePosterCard key={`t2-c-slot-${idx}`} movie={movie} isReady={isBackdropReady} />
            ))}
          </div>
        </div>

        {/* Track 3: Drift Left (58s) — Center Row */}
        <div className="flex shrink-0 w-max select-none py-1.5 sm:py-2 animate-marquee-track-3">
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5">
            {track3.map((movie, idx) => (
              <MarqueePosterCard key={`t3-a-slot-${idx}`} movie={movie} isReady={isBackdropReady} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track3.map((movie, idx) => (
              <MarqueePosterCard key={`t3-b-slot-${idx}`} movie={movie} isReady={isBackdropReady} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track3.map((movie, idx) => (
              <MarqueePosterCard key={`t3-c-slot-${idx}`} movie={movie} isReady={isBackdropReady} />
            ))}
          </div>
        </div>

        {/* Track 4: Drift Right (104s) — Lower-Mid Row */}
        <div className="flex shrink-0 w-max select-none py-1.5 sm:py-2 animate-marquee-track-4">
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5">
            {track4.map((movie, idx) => (
              <MarqueePosterCard key={`t4-a-slot-${idx}`} movie={movie} isReady={isBackdropReady} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track4.map((movie, idx) => (
              <MarqueePosterCard key={`t4-b-slot-${idx}`} movie={movie} isReady={isBackdropReady} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track4.map((movie, idx) => (
              <MarqueePosterCard key={`t4-c-slot-${idx}`} movie={movie} isReady={isBackdropReady} />
            ))}
          </div>
        </div>

        {/* Track 5: Drift Left (82s) — Bottom Row */}
        <div className="flex shrink-0 w-max select-none py-1.5 sm:py-2 animate-marquee-track-5">
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5">
            {track5.map((movie, idx) => (
              <MarqueePosterCard key={`t5-a-slot-${idx}`} movie={movie} isReady={isBackdropReady} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track5.map((movie, idx) => (
              <MarqueePosterCard key={`t5-b-slot-${idx}`} movie={movie} isReady={isBackdropReady} />
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5" aria-hidden="true">
            {track5.map((movie, idx) => (
              <MarqueePosterCard key={`t5-c-slot-${idx}`} movie={movie} isReady={isBackdropReady} />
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
