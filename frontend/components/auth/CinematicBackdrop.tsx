"use client";

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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

/** Fully resolved, decoded artwork for one movie — the only thing a card ever paints. */
interface ResolvedArt {
  /** Decoded poster src (null = every candidate failed → title plaque). */
  src: string | null;
  /** Decoded title-treatment src for landscape fallbacks (null = text title). */
  treatment: string | null;
  isFallback: boolean;
  tint: string | null;
}

/*
 * Synchronized reveal barrier
 * ───────────────────────────
 * Nothing reaches the screen piecemeal. Every unique poster (plus its
 * title-treatment when a landscape fallback is used) is fetched and
 * fully decoded off-DOM first. Only then do ALL cards receive their
 * `src` in one commit (still at opacity 0, `decoding="sync"` so the
 * already-decoded bitmap paints in that same frame), and on the next
 * frame every card, overlay and the ambient tint start the exact same
 * 700ms fade together.
 *
 * Preloads use the SAME request mode as the on-screen <img> (no
 * crossOrigin — /media is same-origin through the Next rewrite, so the
 * canvas never taints). That lets the browser hand the decoded image
 * straight to all 150 card <img>s instead of re-requesting each one.
 */

// Next image optimizer: 384w WebP (~18 KB) instead of the ~450 KB source —
// cards render at ≤208 CSS px, so this is visually identical and makes the
// barrier resolve an order of magnitude faster on the tunnel.
const POSTER_WIDTH = 384;
const POSTER_QUALITY = 75;
// Hard ceiling for the first wave on very slow links. Whatever is decoded
// by then reveals together; the remainder reveals together as one second
// wave once ALL of it has settled — never one-by-one.
const FIRST_WAVE_TIMEOUT_MS = 10_000;

// Module-level caches survive unmounts, so logout → auth is instantly warm.
const resolvedArtCache = new Map<string, ResolvedArt>();
const revealedKeys = new Set<string>();
const retainedImages = new Map<string, HTMLImageElement>();
let cachedUniqueMovies: MovieItem[] = [];

function movieKey(m: MovieItem): string {
  return `${m._id}|${m.posterUrl}|${m.fallbackUrl ?? ""}|${m.titleTreatmentUrl ?? ""}`;
}

function optimized(url: string): string {
  if (!url.startsWith("/media/")) return url;
  return `/_next/image?url=${encodeURIComponent(url)}&w=${POSTER_WIDTH}&q=${POSTER_QUALITY}`;
}

function toRgba(rgbStr: string, alpha: number): string {
  const m = rgbStr.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
  if (!m) return rgbStr;
  return `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${alpha})`;
}

function preloadAndDecode(src: string | undefined | null): Promise<HTMLImageElement | null> {
  if (!src || src.trim().length === 0) return Promise.resolve(null);
  const retained = retainedImages.get(src);
  if (retained) return Promise.resolve(retained);
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = "async";
    (img as HTMLImageElement & { fetchPriority?: string }).fetchPriority = "high";
    img.onload = () => {
      const done = () => {
        // Hold a strong reference so the decoded bitmap stays hot for the
        // on-screen copies (and for the next visit to the auth screen).
        retainedImages.set(src, img);
        resolve(img);
      };
      if (typeof img.decode === "function") img.decode().then(done, done);
      else done();
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function resolveMovieArt(movie: MovieItem): Promise<ResolvedArt> {
  const key = movieKey(movie);
  const cached = resolvedArtCache.get(key);
  if (cached) return cached;

  const convexTint = movie.posterTint || movie.tintColor || null;
  const pickTint = (src: string, img: HTMLImageElement): string | null => {
    let tint = convexTint || getCachedTint(src);
    if (!tint) {
      tint = extractTintFromImage(img);
      if (tint) setCachedTint(src, tint);
    }
    return tint;
  };

  let art: ResolvedArt;

  // 1. Official vertical poster (title-treatment-source)
  const primarySrc = optimized(movie.posterUrl);
  const primary = await preloadAndDecode(primarySrc);
  if (primary) {
    art = { src: primarySrc, treatment: null, isFallback: false, tint: pickTint(primarySrc, primary) };
  } else {
    // 2. Fallback artwork — its title treatment is decoded in the same
    //    barrier so the overlay never pops in after the poster.
    const fallbackSrc =
      movie.fallbackUrl && movie.fallbackUrl !== movie.posterUrl ? optimized(movie.fallbackUrl) : null;
    const treatmentSrc = movie.titleTreatmentUrl ? optimized(movie.titleTreatmentUrl) : null;
    const [fallback, treatmentImg] = await Promise.all([
      preloadAndDecode(fallbackSrc),
      fallbackSrc ? preloadAndDecode(treatmentSrc) : Promise.resolve(null),
    ]);
    if (fallback && fallbackSrc) {
      art = {
        src: fallbackSrc,
        treatment: treatmentImg ? treatmentSrc : null,
        isFallback: true,
        tint: pickTint(fallbackSrc, fallback),
      };
    } else {
      // 3. Nothing decodable: clean title plaque, never a broken image.
      art = { src: null, treatment: null, isFallback: true, tint: convexTint };
    }
  }

  resolvedArtCache.set(key, art);
  return art;
}

interface MarqueePosterCardProps {
  movie?: MovieItem;
  /** Present only once this movie's wave is mounted. */
  art?: ResolvedArt;
  visible: boolean;
}

const FADE = "transition-opacity duration-700 ease-out";

const MarqueePosterCard = React.memo(function MarqueePosterCard({
  movie,
  art,
  visible,
}: MarqueePosterCardProps) {
  // Skeleton unmounts after its fade so 150 shimmer layers stop animating.
  const [skeletonGone, setSkeletonGone] = useState(visible);
  useEffect(() => {
    if (!visible) setSkeletonGone(false);
  }, [visible]);

  const fadeStyle = { opacity: visible ? 1 : 0 };
  const showTitlePlaque = Boolean(art && art.isFallback);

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

        {/* Skeleton base: the wrapper owns the fade (the inner shimmer
            animates opacity itself, which would override a class fade). */}
        {!skeletonGone && (
          <div
            className={`absolute inset-0 pointer-events-none ${FADE}`}
            style={{ opacity: visible ? 0 : 1 }}
            onTransitionEnd={() => {
              if (visible) setSkeletonGone(true);
            }}
          >
            <div className="absolute inset-0 hx-skel bg-[#1C1C1C] rounded-[11px]" />
          </div>
        )}

        {/* Poster artwork — already decoded; paints in the insertion frame
            and fades in lockstep with every other card and the tint. */}
        {art?.src && (
          // eslint-disable-next-line @next/next/no-img-element -- pre-decoded optimizer URL; next/image would re-introduce per-card async loading
          <img
            src={art.src}
            alt=""
            loading="eager"
            decoding="sync"
            draggable={false}
            className={`absolute inset-0 h-full w-full object-cover rounded-[11px] pointer-events-none ${FADE}`}
            style={fadeStyle}
          />
        )}

        {/* Fallback scrim + title (landscape fallback or no artwork at all) */}
        {showTitlePlaque && (
          <div className={`pointer-events-none absolute inset-0 ${FADE}`} style={fadeStyle}>
            <div
              className="absolute inset-0 rounded-[11px]"
              style={{
                background:
                  "linear-gradient(to top, rgba(0,0,0,0.92) 0%, rgba(0,0,0,0.55) 30%, rgba(0,0,0,0.1) 60%, transparent 100%)",
              }}
            />
            <div className="absolute inset-x-2 bottom-3 z-10 flex flex-col items-center justify-end">
              {art?.treatment ? (
                // eslint-disable-next-line @next/next/no-img-element -- pre-decoded optimizer URL
                <img
                  src={art.treatment}
                  alt=""
                  loading="eager"
                  decoding="sync"
                  draggable={false}
                  className="max-h-10 sm:max-h-12 w-auto max-w-[90%] object-contain drop-shadow-[0_2px_8px_rgba(0,0,0,0.95)]"
                />
              ) : (
                <span className="font-sans text-[11px] sm:text-xs font-bold uppercase tracking-wider text-white text-center line-clamp-2 px-1 drop-shadow-[0_2px_4px_rgba(0,0,0,0.95)]">
                  {movie?.title}
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

// 10-item dummy list for consistent wide track geometry before Convex responds
const PLACEHOLDER_ITEMS: (MovieItem | undefined)[] = Array(10).fill(undefined);

// Track definitions: rotation offset + CSS drift animation (speeds live in globals.css)
const TRACKS: { id: string; offset: number; className: string }[] = [
  { id: "t1", offset: 0, className: "animate-marquee-track-1" }, // Drift Left (72s) — Top Row
  { id: "t2", offset: 3, className: "animate-marquee-track-2" }, // Drift Right (88s) — Upper-Mid Row
  { id: "t3", offset: 6, className: "animate-marquee-track-3" }, // Drift Left (58s) — Center Row
  { id: "t4", offset: 2, className: "animate-marquee-track-4" }, // Drift Right (104s) — Lower-Mid Row
  { id: "t5", offset: 5, className: "animate-marquee-track-5" }, // Drift Left (82s) — Bottom Row
];

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const k of a) if (!b.has(k)) return false;
  return true;
}

export function CinematicBackdrop() {
  const publishedMovies = useQuery(api.movies.listPublished);
  const updateMovieTintsMutation = useMutation(api.movies.updateMovieTints);
  // iOS WebKit (especially an embedded browser such as WhatsApp's) has a
  // substantially smaller graphics/process budget than desktop Safari or
  // Chrome. Start conservatively, then enable the animated poster wall only
  // on a desktop-class viewport. This prevents the initial page from
  // decoding and compositing hundreds of poster layers before a user can
  // even choose a profile.
  //
  // Variant resolves post-mount only (null = not yet known): the static
  // fallback carries a crimson ambient wash, and mounting it first on
  // desktop — or emitting it into the SSR HTML — flashes red for a frame
  // before the desktop backdrop takes over. The neutral canvas below is
  // pixel-identical to the page floor, so the first paint is invisible.
  const [backdropMode, setBackdropMode] = useState<"static" | "desktop" | null>(null);
  useEffect(() => {
    const constrained = window.matchMedia("(max-width: 767px), (pointer: coarse)").matches;
    setBackdropMode(constrained ? "static" : "desktop");
  }, []);
  const richBackdrop = backdropMode === "desktop";

  // Filter movies and map directly to official title-treatment-source vertical posters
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
            // Versioned URL from the pipeline when available, so a new admin
            // upload busts the optimizer cache immediately.
            posterUrl: m.titleTreatmentSourceUrl || `/media/${m.assetId}/title-treatment-source.webp`,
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

  const backdropMovies = uniqueMovies;

  // Two-phase reveal state, keyed by movie:
  //   mounted → decoded src handed to the cards (opacity 0)
  //   visible → opacity 1 (set one frame after mount, for all keys at once)
  // Warm start: anything already revealed this session shows instantly.
  const [mounted, setMounted] = useState<ReadonlySet<string>>(() => {
    const warm = new Set<string>();
    for (const m of cachedUniqueMovies) {
      const k = movieKey(m);
      if (revealedKeys.has(k) && resolvedArtCache.has(k)) warm.add(k);
    }
    return warm;
  });
  const [visible, setVisible] = useState<ReadonlySet<string>>(() => new Set(mounted));
  const mountedRef = useRef(mounted);

  // Only re-run the barrier when the actual artwork set changes — not when
  // Convex re-emits the list (e.g. after a tint seed) with identical URLs.
  const moviesRef = useRef(backdropMovies);
  const artSignature = useMemo(() => backdropMovies.map(movieKey).join("\n"), [backdropMovies]);

  // Layout effect: refs are current before any passive effect below reads them.
  useLayoutEffect(() => {
    mountedRef.current = mounted;
    moviesRef.current = backdropMovies;
  }, [backdropMovies, mounted]);

  useEffect(() => {
    if (!richBackdrop) return;

    const movies = moviesRef.current;
    const pending = movies.filter((m) => !mountedRef.current.has(movieKey(m)));
    if (pending.length === 0) return;

    let cancelled = false;
    const settled = new Set<string>();
    const waved = new Set<string>();

    const mountWave = (keys: string[]) => {
      const fresh = keys.filter((k) => !waved.has(k));
      if (cancelled || fresh.length === 0) return;
      fresh.forEach((k) => waved.add(k));
      setMounted((prev) => new Set([...prev, ...fresh]));
    };

    const timer = window.setTimeout(() => mountWave([...settled]), FIRST_WAVE_TIMEOUT_MS);

    Promise.all(
      pending.map((movie) =>
        resolveMovieArt(movie).then((art) => {
          settled.add(movieKey(movie));
          // Seed Convex with newly extracted tints so future visits have 0ms latency
          if (!movie.posterTint && art.tint) {
            updateMovieTintsMutation({ assetId: movie.assetId, posterTint: art.tint }).catch(() => {});
          }
        }),
      ),
    ).then(() => {
      window.clearTimeout(timer);
      mountWave(pending.map(movieKey));
    });

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [artSignature, richBackdrop, updateMovieTintsMutation]);

  // Mounted → visible on the frame AFTER the mount commit has painted, so the
  // opacity transition always runs (and runs for every card simultaneously).
  useEffect(() => {
    if (setsEqual(mounted, visible)) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        mounted.forEach((k) => revealedKeys.add(k));
        setVisible(new Set(mounted));
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [mounted, visible]);

  // Ambient floor colors: Convex poster tints up front (so the layer is
  // painted-but-transparent before the reveal), refined by any tints
  // extracted during the barrier — always sampled from the actual posters.
  const zoneColors = useMemo(() => {
    const tints = backdropMovies
      .map((m) => resolvedArtCache.get(movieKey(m))?.tint || m.posterTint || m.tintColor)
      .filter(Boolean) as string[];
    if (tints.length === 0) return null;

    const n = tints.length;
    // Map whatever movie posters exist into the 5 atmospheric floor zones
    return {
      topLeft: tints[0],
      topRight: tints[1 % n],
      center: tints[n > 2 ? 2 % n : 0],
      bottomLeft: tints[n > 3 ? 3 % n : 0],
      bottomRight: tints[n > 4 ? 4 % n : 1 % n],
    };
    // `mounted` changes exactly when new extracted tints land in the cache.
  }, [backdropMovies, mounted]);

  const tintVisible = visible.size > 0;

  // Create 5 distinct staggered rows with constant 10-item geometry (identical velocity in skeleton or filled state)
  const tracks = useMemo(() => {
    let baseList: (MovieItem | undefined)[] =
      backdropMovies.length > 0 ? [...backdropMovies] : PLACEHOLDER_ITEMS;

    // Pad to 10 items so track width is generous across all screens and loops seamlessly
    const cardCount = 10;
    if (backdropMovies.length > 0) {
      while (baseList.length < cardCount) {
        baseList = [...baseList, ...backdropMovies];
      }
      if (baseList.length > cardCount) {
        baseList = baseList.slice(0, cardCount);
      }
    }

    return TRACKS.map((t) => ({
      ...t,
      items: [...baseList.slice(t.offset), ...baseList.slice(0, t.offset)],
    }));
  }, [backdropMovies]);

  // A static, GPU-cheap fallback for phones and embedded WebViews. The
  // profile UI remains identical; the layered ambient tint preserves the
  // cinema mood without decoded poster textures or scrolling compositor
  // planes.
  //
  // Variant unknown (first paint / SSR): plain canvas. Emitting the static
  // crimson wash here would flash red on desktop before the effect below
  // resolves the real variant.
  if (backdropMode === null) {
    return (
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-[#0A0A0A]"
      />
    );
  }
  if (!richBackdrop) {
    return (
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-[#0A0A0A]"
        style={{
          background:
            "radial-gradient(ellipse at 50% -12%, rgba(230,0,35,0.22), transparent 58%), radial-gradient(ellipse at 105% 42%, rgba(116,30,53,0.16), transparent 56%), radial-gradient(ellipse at -8% 100%, rgba(90,20,36,0.18), transparent 54%), #0A0A0A",
        }}
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-[#0A0A0A] select-none"
    >
      {/* 1. Base Background Multi-Chromatic Ambient Tapestry — 100% sampled from movie posters.
             Always mounted so its fade starts on the same frame as the posters. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
        <div
          className={`absolute inset-0 ${FADE}`}
          style={{
            opacity: tintVisible && zoneColors ? 1 : 0,
            background: zoneColors
              ? [
                  `radial-gradient(circle at 14% 18%, ${toRgba(zoneColors.topLeft, 0.55)} 0%, ${toRgba(zoneColors.topLeft, 0.16)} 40%, transparent 70%)`,
                  `radial-gradient(circle at 86% 18%, ${toRgba(zoneColors.topRight, 0.55)} 0%, ${toRgba(zoneColors.topRight, 0.16)} 40%, transparent 70%)`,
                  `radial-gradient(circle at 50% 50%, ${toRgba(zoneColors.center, 0.45)} 0%, ${toRgba(zoneColors.center, 0.18)} 40%, transparent 75%)`,
                  `radial-gradient(circle at 16% 82%, ${toRgba(zoneColors.bottomLeft, 0.5)} 0%, ${toRgba(zoneColors.bottomLeft, 0.16)} 40%, transparent 70%)`,
                  `radial-gradient(circle at 84% 82%, ${toRgba(zoneColors.bottomRight, 0.55)} 0%, ${toRgba(zoneColors.bottomRight, 0.16)} 40%, transparent 70%)`,
                ].join(", ")
              : "none",
            transform: "translateZ(0)",
          }}
        />
      </div>

      {/* 5 Continuous Poster Marquee Tracks — Hardware Isolated Compositor Plane, Zero Layout Reflow */}
      <div
          className="absolute inset-x-0 -inset-y-10 sm:-inset-y-16 flex flex-col justify-center items-center gap-2.5 sm:gap-4 md:gap-5 opacity-100 select-none"
        style={{ contain: "layout paint" }}
      >
        {tracks.map((track) => (
          <div
            key={track.id}
            className={`flex shrink-0 w-max select-none py-1.5 sm:py-2 ${track.className}`}
          >
            {(["a", "b", "c"] as const).map((copy) => (
              <div
                key={copy}
                className="flex shrink-0 items-center gap-3 sm:gap-5 pr-3 sm:pr-5"
                aria-hidden={copy === "a" ? undefined : "true"}
              >
                {track.items.map((movie, idx) => {
                  const key = movie ? movieKey(movie) : null;
                  return (
                    <MarqueePosterCard
                      key={`${track.id}-${copy}-slot-${idx}`}
                      movie={movie}
                      art={key && mounted.has(key) ? resolvedArtCache.get(key) : undefined}
                      visible={Boolean(key && visible.has(key))}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        ))}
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
