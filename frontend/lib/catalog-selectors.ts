import type { LibraryAsset, ProcessingJobCard } from "@/types/v3";

export type CatalogFilter = "all" | "unwatched" | "in-progress" | "watchlist" | "4k" | "hdr" | "surround";
export type CatalogSort = "recent" | "title" | "duration";

/** Consumer sort control exposes a subset; aliases keep imports stable. */
export type GuideFilter = CatalogFilter;
export type GuideSort = CatalogSort;

export function filterTitles(
  library: LibraryAsset[],
  query: string,
  filter: CatalogFilter,
  watchlistIds: string[],
  continueIds: Set<string>,
): LibraryAsset[] {
  let list = [...library];
  const q = query.toLowerCase().trim();
  if (q) {
    list = list.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        (item.releaseYear != null && String(item.releaseYear) === q),
    );
  }
  switch (filter) {
    case "4k":
      list = list.filter(
        (item) => item.quality?.resolution?.includes("4K") || item.quality?.resolution?.includes("2160"),
      );
      break;
    case "hdr":
      list = list.filter((item) => item.quality?.dolbyVision || Boolean(item.quality?.hdr));
      break;
    case "surround":
      list = list.filter(
        (item) => (item.quality?.audioChannels ?? 0) >= 6 || !!item.quality?.audioLabel?.includes("5.1"),
      );
      break;
    case "watchlist":
      list = list.filter((item) => watchlistIds.includes(item.id));
      break;
    case "unwatched":
      list = list.filter((item) => !continueIds.has(item.id));
      break;
    case "in-progress":
      list = list.filter((item) => continueIds.has(item.id));
      break;
    case "all":
      break;
  }
  return list;
}

export function sortTitles(list: LibraryAsset[], sort: CatalogSort): LibraryAsset[] {
  const next = [...list];
  if (sort === "title") next.sort((a, b) => a.title.localeCompare(b.title));
  else if (sort === "duration") next.sort((a, b) => (b.durationSeconds ?? 0) - (a.durationSeconds ?? 0));
  return next;
}

export interface GenreRow {
  genre: string;
  assets: LibraryAsset[];
}

/**
 * Dynamic thematic micro-rails powered by EmbeddingGemma 2:
 * Groups titles into evocative semantic micro-rails derived from 256d vector embeddings.
 * Enforces single-primary classification so titles never duplicate across multiple rows.
 * Small catalogs keep one row per shelf by design (merging singletons would
 * break the single-primary guarantee); shelf REUSE pressure in the minter
 * keeps the rail count cohesive instead.
 * Falls back to standard TMDB genres if micro-rails are absent across the library.
 * Busiest rails first, alphabetical tiebreak.
 */
/** Extra signals for the v3 Spotlight and Rail scorers. All optional — omitted = v1 behavior. */
export interface SpotlightContext {
  /** Current viewer's watchlist asset ids (demand signal). */
  watchlistIds?: string[];
  /** Asset ids the viewer has finished (sit-out signal). */
  completedIds?: string[];
  /** assetId -> Convex publishedAt ms (first sync, preserved on edits). */
  publishedAt?: Record<string, number>;
  /** Nearly-finished resume titles that are still in the library (urgency). */
  urgentResumeIds?: string[];
  /** Local hour 0–23 for the time-of-day fit (default: current hour). */
  nowHour?: number;
  /** Day of week 0 (Sunday) to 6 (Saturday) for weekly mood curations (default: current local day). */
  nowDay?: number;
  /** Global recent billboard picks from Convex (rotation signal). */
  recentPicks?: Array<{ assetId: string; pickedAt: number }>;
  /** 256d normalized viewer taste vector from viewing history (Use Case 2). */
  viewerTasteVector?: number[];
  /** Active guide tab (home, movies, shows) for tab-specific curation. */
  tab?: "home" | "movies" | "shows";
  /** Asset id the viewer just exited from the player (demoted to prevent immediate re-spotlight). */
  recentlyWatchedId?: string | null;
  /** Disallowed or previously displayed hero to force advancement to the next candidate. */
  excludedHeroId?: string | null;
}

function embeddingAffinity(vectorA?: number[] | null, vectorB?: number[] | null): number {
  if (!vectorA || !vectorB || vectorA.length === 0 || vectorA.length !== vectorB.length) return 0;
  let dot = 0;
  for (let i = 0; i < vectorA.length; i++) {
    dot += vectorA[i] * vectorB[i];
  }
  return Math.max(0, Math.min(1, (dot - 0.5) / 0.45));
}

/**
 * Smart Editorial & Personalized Rail Ranker:
 * Replaces arbitrary alphabetical ordering with a multi-signal scoring system:
 * 1. Viewer Taste Vector Match (EmbeddingGemma 2): up to +40 points
 * 2. Watchlist & Active Demand: up to +30 points
 * 3. Freshness & Window Urgency (PVOD window arrivals): up to +30 points
 * 4. Temporal Mood Fit (Time of day / day of week): up to +18 points
 * 5. Quality & High-Fidelity Master (Rating, 4K/HDR): up to +15 points
 * 6. Catalog Depth bonus (logarithmic): up to +12 points
 * Stable tie-breaker: newest arrival in rail (NOT alphabetical).
 */
export function scoreGenreRail(
  genre: string,
  assets: LibraryAsset[],
  ctx: SpotlightContext = {},
): number {
  if (assets.length === 0) return 0;

  let score = 0;
  const genreLower = genre.toLowerCase();

  // 1. Taste Vector Affinity
  if (ctx.viewerTasteVector && ctx.viewerTasteVector.length > 0) {
    let maxAffinity = 0;
    for (const a of assets) {
      const aff = embeddingAffinity(a.embedding, ctx.viewerTasteVector);
      if (aff > maxAffinity) maxAffinity = aff;
    }
    score += maxAffinity * 40;
  }

  // 2. Watchlist & Active Demand
  const watchSet = new Set(ctx.watchlistIds ?? []);
  const urgentSet = new Set(ctx.urgentResumeIds ?? []);
  let watchlistHits = 0;
  let urgentHits = 0;
  for (const a of assets) {
    if (watchSet.has(a.id)) watchlistHits++;
    if (urgentSet.has(a.id)) urgentHits++;
  }
  if (watchlistHits > 0) score += Math.min(30, watchlistHits * 15);
  if (urgentHits > 0) score += Math.min(20, urgentHits * 10);

  // 3. Freshness & Exclusive Window
  const nowMs = Date.now();
  let maxFreshnessScore = 0;
  for (const a of assets) {
    let freshPts = 0;
    const pubMs = ctx.publishedAt?.[a.id];
    if (typeof pubMs === "number" && pubMs > 0) {
      const daysOld = Math.max(0, (nowMs - pubMs) / 86_400_000);
      if (daysOld < 7) freshPts = 30;
      else if (daysOld < 14) freshPts = 20;
      else if (daysOld < 30) freshPts = 10;
    } else if (a.releaseYear && a.releaseYear >= 2025) {
      freshPts = 15;
    }
    if (freshPts > maxFreshnessScore) maxFreshnessScore = freshPts;
  }
  score += maxFreshnessScore;

  // 4. Temporal Mood Affinity
  if (typeof ctx.nowHour === "number") {
    const hour = ctx.nowHour;
    const day = typeof ctx.nowDay === "number" ? ctx.nowDay : new Date().getDay();
    const isWeekend = day === 5 || day === 6 || day === 0;

    if (hour >= 22 || hour < 4) {
      // Late Night: thrillers, crime, horror, gritty action, mystery
      if (
        genreLower.includes("thrill") ||
        genreLower.includes("crime") ||
        genreLower.includes("action") ||
        genreLower.includes("mystery") ||
        genreLower.includes("horror") ||
        genreLower.includes("dark")
      ) {
        score += 18;
      }
    } else if (hour >= 18 && hour < 22) {
      // Evening Prime Time: blockbuster action, sci-fi, epic, drama
      if (
        genreLower.includes("epic") ||
        genreLower.includes("sci-fi") ||
        genreLower.includes("science") ||
        genreLower.includes("drama") ||
        genreLower.includes("action")
      ) {
        score += 18;
      }
    } else {
      // Morning & Afternoon: comedy, adventure, family, animation
      if (
        genreLower.includes("comedy") ||
        genreLower.includes("adventure") ||
        genreLower.includes("family") ||
        genreLower.includes("animation")
      ) {
        score += 18;
      }
    }

    if (isWeekend && (genreLower.includes("action") || genreLower.includes("epic") || genreLower.includes("blockbuster"))) {
      score += 8;
    }
  }

  // 5. Quality & High-Fidelity Master
  let totalRating = 0;
  let ratedCount = 0;
  let hasUhd = false;
  for (const a of assets) {
    if (typeof a.voteAverage === "number" && a.voteAverage > 0) {
      totalRating += a.voteAverage;
      ratedCount++;
    }
    if (a.quality?.tierKey === "t2160" || a.quality?.dolbyVision) {
      hasUhd = true;
    }
  }
  if (ratedCount > 0) {
    const avg = totalRating / ratedCount;
    score += (avg / 10) * 12;
  }
  if (hasUhd) score += 3;

  // 6. Catalog Depth Bonus (logarithmic)
  score += Math.min(12, Math.log2(assets.length + 1) * 6);

  return score;
}

/**
 * Intelligent Rail Selector:
 * Enforces single-primary classification so titles never duplicate across multiple rows.
 * Ranks rows smartly using viewer taste vectors, demand, freshness, and temporal context.
 * Ties resolve deterministically by the newest arrival in the shelf (NOT alphabetical).
 */
export function groupTitlesByGenre(
  library: LibraryAsset[],
  sort: CatalogSort,
  ctx: SpotlightContext = {},
): GenreRow[] {
  if (library.length === 0) return [];

  const hasThematicRails = library.some(
    (a) =>
      (a.thematic_rails && a.thematic_rails.length > 0) ||
      (a.thematicRails && a.thematicRails.length > 0),
  );

  const buckets = new Map<string, LibraryAsset[]>();

  if (!hasThematicRails) {
    // Legacy fallback: multi-genre grouping with standard TMDB genres
    for (const asset of library) {
      const assetGenres = [
        ...new Set((asset.genres ?? []).map((g) => g.trim()).filter(Boolean)),
      ];
      for (const rail of assetGenres) {
        const bucket = buckets.get(rail);
        if (bucket) bucket.push(asset);
        else buckets.set(rail, [asset]);
      }
    }
  } else {
    // Thematic micro-rails powered by EmbeddingGemma 2:
    // Each title maps strictly to ONE primary category to eliminate duplication.
    for (const asset of library) {
      const assetThematic = [
        ...new Set(
          [...(asset.thematic_rails ?? []), ...(asset.thematicRails ?? [])]
            .map((g) => g.trim())
            .filter(Boolean),
        ),
      ];
      const assetGenres = [
        ...new Set((asset.genres ?? []).map((g) => g.trim()).filter(Boolean)),
      ];
      const primary = assetThematic[0] ?? assetGenres[0];
      if (!primary) continue;

      const bucket = buckets.get(primary);
      if (bucket) bucket.push(asset);
      else buckets.set(primary, [asset]);
    }
  }

  const newestInRail = (assets: LibraryAsset[]): number => {
    let best = 0;
    for (const a of assets) {
      const ts = ctx.publishedAt?.[a.id] ?? (a.releaseYear ? a.releaseYear * 1000 : 0);
      if (ts > best) best = ts;
    }
    return best;
  };

  return [...buckets.entries()]
    .map(([genre, assets]) => ({
      genre,
      assets: sortTitles(assets, sort),
      score: scoreGenreRail(genre, assets, ctx),
      recency: newestInRail(assets),
    }))
    .sort((a, b) => b.score - a.score || b.recency - a.recency || a.genre.localeCompare(b.genre))
    .map(({ genre, assets }) => ({ genre, assets }));
}


/**
 * Freshness decay window: rank-scaled new-arrival bonus fades linearly to
 * zero this many days after publication. Rank (not the flat window) does
 * the real work on high-churn shelves where everything is "new".
 */
export const SPOTLIGHT_FRESH_DAYS = 30;

/**
 * Curated hero v3: manual admin spotlight wins outright; otherwise every
 * genre-enriched title is scored on watch state, rank-scaled freshness with
 * a smooth age decay, urgency, time-of-day fit, artwork, metadata, quality,
 * demand, and tab/viewing context. Returns an ordered candidate slate.
 */
export interface SpotlightScorePart {
  key: string;
  label: string;
  points: number;
}

export interface SpotlightCandidateScore {
  asset: LibraryAsset;
  total: number;
  parts: SpotlightScorePart[];
  finished: boolean;
}

/** Raw taste affinity in [0,1] between two equal-length unit vectors. */
export function tasteAffinity01(vectorA?: number[] | null, vectorB?: number[] | null): number {
  return embeddingAffinity(vectorA, vectorB);
}

/** Normalized mean of completed-title vectors. Undefined when empty. */
export function viewerTasteCentroid(vectors: number[][]): number[] | undefined {
  const usable = vectors.filter((v) => Array.isArray(v) && v.length > 0);
  if (usable.length === 0) return undefined;
  const dim = usable[0].length;
  if (!usable.every((v) => v.length === dim)) return undefined;
  const centroid = new Array<number>(dim).fill(0);
  for (const vec of usable) {
    for (let i = 0; i < dim; i++) centroid[i] += vec[i];
  }
  let normSq = 0;
  for (let i = 0; i < dim; i++) {
    centroid[i] /= usable.length;
    normSq += centroid[i] * centroid[i];
  }
  const norm = Math.sqrt(normSq);
  if (norm > 0) {
    for (let i = 0; i < dim; i++) centroid[i] /= norm;
  }
  return centroid;
}

interface SpotlightScoreShared {
  continueIds: Set<string>;
  watchSet: Set<string>;
  completedSet: Set<string>;
  urgentSet: Set<string>;
  nowHour: number;
  nowDay: number;
  rankOf: Map<string, number>;
  rankDenom: number;
  rankedLen: number;
  now: number;
  lastPickAt: Map<string, number>;
  currentYear: number;
  ctx: SpotlightContext;
}

function prepareSpotlightScoring(
  library: LibraryAsset[],
  continueIds: Set<string>,
  ctx: SpotlightContext,
): { eligible: LibraryAsset[]; shared: SpotlightScoreShared } {
  const libraryIds = new Set(library.map((a) => a.id));
  const watchSet = new Set((ctx.watchlistIds ?? []).filter((id) => libraryIds.has(id)));
  const completedSet = new Set(ctx.completedIds ?? []);
  const urgentSet = new Set(ctx.urgentResumeIds ?? []);
  const nowHour = ctx.nowHour ?? new Date().getHours();
  const nowDay = ctx.nowDay ?? new Date().getDay();

  const eligible = library.filter((a) => (a.genres ?? []).some((g) => g.trim()));
  const ranked = eligible
    .filter((a) => typeof ctx.publishedAt?.[a.id] === "number")
    .sort((x, y) => (ctx.publishedAt?.[y.id] ?? 0) - (ctx.publishedAt?.[x.id] ?? 0));
  const rankOf = new Map(ranked.map((a, i) => [a.id, i] as const));
  const rankDenom = Math.max(1, ranked.length - 1);
  const now = Date.now();
  const lastPickAt = new Map<string, number>();
  for (const p of ctx.recentPicks ?? []) {
    const prev = lastPickAt.get(p.assetId);
    if (prev == null || p.pickedAt > prev) lastPickAt.set(p.assetId, p.pickedAt);
  }
  const currentYear = new Date().getFullYear();
  return {
    eligible,
    shared: {
      continueIds, watchSet, completedSet, urgentSet, nowHour, nowDay,
      rankOf, rankDenom, rankedLen: ranked.length, now, lastPickAt, currentYear, ctx,
    },
  };
}

/**
 * Score one hero candidate, recording every signal's contribution.
 * This is the exact math behind pickSpotlightSlate — the slate ranker sums
 * these same parts. Exported so the Intelligence tab can show why a title
 * wins instead of asking admins to trust a black box.
 */
function scoreOne(
  a: LibraryAsset,
  s: SpotlightScoreShared,
): { total: number; parts: SpotlightScorePart[]; finished: boolean } {
  const parts: SpotlightScorePart[] = [];
  const add = (key: string, label: string, points: number) => {
    if (points !== 0) parts.push({ key, label, points });
  };
  let total = 0;
  const finished = s.completedSet.has(a.id);
  if (finished) {
    total -= 25;
    add("watch", "Finished (sit out)", -25);
  } else if (!s.continueIds.has(a.id)) {
    total += 50;
    add("watch", "Fresh discovery", 50);
  }

  if (!finished && typeof s.ctx.publishedAt?.[a.id] === "number") {
    const rankFactor = s.rankedLen > 1 ? 1 - (s.rankOf.get(a.id) ?? s.rankDenom) / s.rankDenom : 1;
    const ageDays = Math.max(0, (s.now - (s.ctx.publishedAt?.[a.id] as number)) / 86400000);
    const decay = Math.max(0, 1 - ageDays / SPOTLIGHT_FRESH_DAYS);
    const pts = Math.round(25 * rankFactor * decay);
    total += pts;
    add("freshness", "Rank-scaled freshness", pts);
  }

  if (!finished && s.urgentSet.has(a.id)) {
    total += 30;
    add("urgency", "Nearly finished", 30);
  }

  if (a.backdropUrl) {
    total += 20;
    add("artwork", "Backdrop ready", 20);
  }
  if (a.titleTreatmentUrl) {
    total += 20;
    add("artwork", "Title treatment ready", 20);
  }
  if (a.posterUrl) {
    total += 8;
    add("artwork", "Poster ready", 8);
  }

  const syn = (a.synopsis ?? "").trim();
  if (syn.length > 40) {
    total += 10;
    add("metadata", "Rich synopsis", 10);
  } else if (syn.length > 0) {
    total += 4;
    add("metadata", "Short synopsis", 4);
  }

  if (typeof a.voteAverage === "number" && Number.isFinite(a.voteAverage)) {
    const pts = Math.max(0, Math.min(16, (a.voteAverage - 6) * 4));
    total += pts;
    add("rating", "TMDB rating", pts);
  }
  if (typeof a.releaseYear === "number" && Number.isFinite(a.releaseYear)) {
    const age = s.currentYear - a.releaseYear;
    const pts = age <= 0 ? 12 : age <= 2 ? 10 : age <= 5 ? 6 : age <= 10 ? 3 : 0;
    total += pts;
    add("recency", "Release window", pts);
  }

  const res = a.quality?.resolution ?? "";
  if (res.includes("2160") || res.includes("4K")) {
    total += 8;
    add("quality", "4K master", 8);
  }
  if (a.quality?.dolbyVision || a.quality?.hdr) {
    total += 6;
    add("quality", "HDR/DV master", 6);
  }
  if ((a.quality?.audioChannels ?? 0) >= 6 || (a.quality?.audioLabel ?? "").includes("5.1")) {
    total += 3;
    add("quality", "Surround master", 3);
  }

  if (typeof a.runtimeMin === "number" && a.runtimeMin > 0) {
    const late = s.nowHour >= 22 || s.nowHour < 5;
    if (late) {
      if (a.runtimeMin > 150) {
        total -= 15;
        add("circadian", "Late-night epic penalty", -15);
      } else if (a.runtimeMin <= 105) {
        total += 10;
        add("circadian", "Late-night compact bonus", 10);
      }
    } else if (s.nowHour >= 18 && s.nowHour < 22 && a.runtimeMin > 150) {
      total += 5;
      add("circadian", "Prime-time epic bonus", 5);
    }
  }

  const genreNames = (a.genres ?? []).map((g) => g.toLowerCase().trim());
  if (s.nowDay === 5 || s.nowDay === 6) {
    if (genreNames.some((g) => g === "action" || g === "adventure" || g === "science fiction" || g === "thriller")) {
      total += 14;
      add("weekday", "Weekend mood fit", 14);
    }
  } else if (s.nowDay === 0) {
    if (genreNames.some((g) => g === "comedy" || g === "animation" || g === "family" || g === "drama")) {
      total += 14;
      add("weekday", "Sunday mood fit", 14);
    }
  } else {
    if (genreNames.some((g) => g === "mystery" || g === "crime" || g === "documentary")) {
      total += 10;
      add("weekday", "Weekday mood fit", 10);
    }
  }

  if (s.watchSet.has(a.id)) {
    total += 12;
    add("demand", "On watchlist", 12);
  }

  if (s.ctx.viewerTasteVector && a.embedding && a.embedding.length === s.ctx.viewerTasteVector.length) {
    let dot = 0;
    for (let i = 0; i < s.ctx.viewerTasteVector.length; i++) {
      dot += s.ctx.viewerTasteVector[i] * a.embedding[i];
    }
    const affinity = Math.max(0, Math.min(1, (dot - 0.5) / 0.45));
    // Taste carries the hero: 256d vectors cluster tightly (dots 0.71–0.74
    // across the catalog), so the max +50 lets real affinity outvote the
    // ~200pts of heuristic signals instead of whispering at +35.
    const pts = Math.round(affinity * 50);
    total += pts;
    add("affinity", `Taste affinity (dot ${dot.toFixed(2)})`, pts);
  }

  const last = s.lastPickAt.get(a.id);
  if (last != null) {
    const days = (s.now - last) / 86400000;
    if (days < 1) {
      // Stable today
    } else if (days < 2) {
      total -= 40;
      add("rotation", "Spotlighted yesterday", -40);
    } else if (days < 5) {
      total -= 15;
      add("rotation", "Spotlighted this week", -15);
    }
  }

  // Demote title the viewer just watched / exited from player
  if (s.ctx.recentlyWatchedId && a.id === s.ctx.recentlyWatchedId) {
    total -= 80;
    add("rotation", "Just watched", -80);
  }

  // Demote excluded hero to force advancement to the next candidate on rotation events
  if (s.ctx.excludedHeroId && a.id === s.ctx.excludedHeroId) {
    total -= 60;
    add("rotation", "Excluded hero", -60);
  }

  // Tab-specific curation
  if (s.ctx.tab === "movies") {
    const isShow = genreNames.some((g) => g.includes("series") || g.includes("show") || g.includes("tv"));
    if (isShow) {
      total -= 25;
      add("tab", "Series on Movies tab", -25);
    } else if (typeof a.runtimeMin === "number" && a.runtimeMin >= 40) {
      total += 15;
      add("tab", "Feature-length film", 15);
    }
  } else if (s.ctx.tab === "shows") {
    const isShow = genreNames.some((g) => g.includes("series") || g.includes("documentary") || g.includes("animation") || g.includes("show") || g.includes("tv"));
    if (isShow) {
      total += 25;
      add("tab", "Show fit", 25);
    } else {
      total -= 25;
      add("tab", "Non-show demotion", -25);
    }
  }

  return { total, parts, finished };
}

/**
 * Score one hero candidate with full signal attribution (see scoreOne).
 * Exported for the Intelligence tab; pickSpotlightSlate uses the same path.
 */
export function scoreSpotlightCandidate(
  a: LibraryAsset,
  library: LibraryAsset[],
  continueIds: Set<string>,
  ctx: SpotlightContext = {},
): SpotlightCandidateScore {
  const { shared } = prepareSpotlightScoring(library, continueIds, ctx);
  const one = scoreOne(a, shared);
  return { asset: a, total: one.total, parts: one.parts, finished: one.finished };
}
/**
 * Curated hero v3: manual admin spotlight wins outright; otherwise every
 * genre-enriched title is scored on watch state, rank-scaled freshness with
 * a smooth age decay, urgency, time-of-day fit, artwork, metadata, quality,
 * demand, and tab/viewing context. Returns an ordered candidate slate.
 */
export function pickSpotlightSlate(
  library: LibraryAsset[],
  continueIds: Set<string>,
  query: string,
  filter: CatalogFilter,
  ctx: SpotlightContext = {},
): LibraryAsset[] {
  if (query.trim() || filter !== "all" || library.length === 0) return [];
  const manual = library.find((a) => a.isSpotlight);
  if (manual) return [manual];

  const { eligible, shared } = prepareSpotlightScoring(library, continueIds, ctx);
  if (eligible.length === 0) return [];

  let coldBest: LibraryAsset | null = null;
  let coldBestTs = -Infinity;
  let coldBestScore = -Infinity;

  const scored: Array<{ asset: LibraryAsset; score: number }> = [];

  for (const a of eligible) {
    const one = scoreOne(a, shared);
    scored.push({ asset: a, score: one.total });

    const ts = typeof ctx.publishedAt?.[a.id] === "number" ? (ctx.publishedAt?.[a.id] as number) : -Infinity;
    let coldTs = -Infinity;
    if (ts > -Infinity) {
      const ageDays = Math.max(0, (shared.now - ts) / 86400000);
      if (ageDays < SPOTLIGHT_FRESH_DAYS) coldTs = ts;
    }
    if (coldTs > -Infinity && (coldTs > coldBestTs || (coldTs === coldBestTs && one.total > coldBestScore))) {
      coldBestTs = coldTs;
      coldBestScore = one.total;
      coldBest = a;
    }
  }

  scored.sort((x, y) => y.score - x.score);

  if (
    coldBest &&
    coldBestTs > -Infinity &&
    !ctx.viewerTasteVector &&
    shared.completedSet.size === 0 &&
    continueIds.size === 0 &&
    shared.watchSet.size === 0 &&
    (ctx.recentPicks ?? []).length === 0
  ) {
    const withoutCold = scored.filter((x) => x.asset.id !== coldBest!.id);
    return [coldBest, ...withoutCold.map((x) => x.asset)];
  }

  return scored.map((x) => x.asset);
}

export function pickSpotlight(
  library: LibraryAsset[],
  continueIds: Set<string>,
  query: string,
  filter: CatalogFilter,
  ctx: SpotlightContext = {},
): LibraryAsset | null {
  const slate = pickSpotlightSlate(library, continueIds, query, filter, ctx);
  return slate[0] ?? null;
}

/** Featured preparing title when the ready library has nothing to spotlight yet. */
export function pickProcessingSpotlight(
  processing: ProcessingJobCard[],
  query: string,
  filter: CatalogFilter,
): ProcessingJobCard | null {
  if (query.trim() || filter !== "all") return null;
  const active = activeJobs(processing);
  return active[0] ?? null;
}

export function activeJobs(processing: ProcessingJobCard[]): ProcessingJobCard[] {
  return processing.filter((j) => j.status === "RUNNING" || j.status === "QUEUED");
}

export function failedJobs(processing: ProcessingJobCard[]): ProcessingJobCard[] {
  return processing.filter((j) => j.status === "FAILED" || j.status === "CANCELLED");
}

export function etaLabel(etaSeconds: number | null, progressPercent: number): string {
  if (progressPercent < 5 || etaSeconds == null || etaSeconds <= 0) return "Not ready yet";
  if (etaSeconds < 60) return "Ready in under a minute";
  if (etaSeconds < 300) return "Ready in about 5 min";
  if (etaSeconds < 3600) return `Ready in about ${Math.max(5, Math.round(etaSeconds / 300) * 5)} min`;
  const hours = Math.floor(etaSeconds / 3600);
  const mins = Math.round((etaSeconds % 3600) / 60);
  if (mins <= 0) return hours === 1 ? "Ready in about 1 h" : `Ready in about ${hours} h`;
  return `Ready in about ${hours} h ${mins} min`;
}

export function remainingLabel(position: number, duration: number): string | null {
  if (position <= 30 || !duration) return position > 30 ? "Resume" : null;
  const remaining = Math.max(0, duration - position);
  if (remaining < 60) return "Play";
  if (remaining < 3600) return `Resume · ${Math.round(remaining / 60)} min left`;
  return `Resume · ${Math.floor(remaining / 3600)} h ${Math.round((remaining % 3600) / 60)} min left`;
}

export function watchRemaining(position: number, duration: number): string {
  const remaining = Math.max(0, duration - position);
  if (remaining < 60) return "Under a minute left";
  if (remaining < 3600) return `${Math.round(remaining / 60)} min left`;
  const hours = Math.floor(remaining / 3600);
  const mins = Math.round((remaining % 3600) / 60);
  return mins > 0 ? `${hours} h ${mins} min left` : `${hours} h left`;
}

export interface StingerJump {
  label: string;
  at: number;
}

/**
 * Next unwatched stinger jump for a credit-marked title parked in credits:
 * the first stinger whose end is still ahead of the playhead. Null
 * otherwise (unmarked titles, pre-credits positions, all stingers behind).
 * Callers jump to `at` (player applies the standard -5s rewind).
 */
export function stingerJumpFor(
  asset: LibraryAsset,
  positionSeconds: number,
  durationSeconds: number,
): StingerJump | null {
  const stingers = (asset.postCreditStingers ?? []).filter(
    (s) => typeof s?.startSeconds === "number" && s.startSeconds >= 0,
  );
  if (
    asset.creditsStartSeconds == null ||
    asset.hasPostCredits !== true ||
    stingers.length === 0 ||
    !(positionSeconds >= asset.creditsStartSeconds)
  ) {
    return null;
  }
  const idx = stingers.findIndex(
    (s) => (s.endSeconds ?? durationSeconds) > positionSeconds,
  );
  if (idx < 0) return null;
  return {
    label: `Post Credit Scene ${idx + 1}`,
    at: Math.max(0, Math.floor(stingers[idx].startSeconds)),
  };
}

/** Viewer durations: never seconds when minutes exist, never placeholders. */
export function viewerDuration(totalSeconds: number | null | undefined): string | null {
  if (totalSeconds == null || !Number.isFinite(totalSeconds) || totalSeconds <= 0) return null;
  const total = Math.floor(totalSeconds);
  if (total < 60) return `${total} sec`;
  if (total < 3600) return `${Math.floor(total / 60)} min`;
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  return mins > 0 ? `${hours} h ${mins} min` : `${hours} h`;
}
