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
 * Netflix-style homepage rows: one rail per TMDB genre, busiest first,
 * alphabetical tiebreak. Titles without genre metadata are skipped here —
 * the grid/search path still shows everything.
 */
export function groupTitlesByGenre(
  library: LibraryAsset[],
  sort: CatalogSort,
): GenreRow[] {
  const buckets = new Map<string, LibraryAsset[]>();
  for (const asset of library) {
    const genres = [...new Set((asset.genres ?? []).map((g) => g.trim()).filter(Boolean))];
    for (const genre of genres) {
      const bucket = buckets.get(genre);
      if (bucket) bucket.push(asset);
      else buckets.set(genre, [asset]);
    }
  }
  return [...buckets.entries()]
    .map(([genre, assets]) => ({ genre, assets: sortTitles(assets, sort) }))
    .sort((a, b) => b.assets.length - a.assets.length || a.genre.localeCompare(b.genre));
}

/** Extra signals for the v3 Spotlight scorer. All optional — omitted = v1 behavior. */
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
}

/**
 * Freshness decay window: rank-scaled new-arrival bonus fades linearly to
 * zero this many days after publication. Rank (not the flat window) does
 * the real work on high-churn shelves where everything is "new".
 */
export const SPOTLIGHT_FRESH_DAYS = 30;

/** Curated hero v3: manual admin spotlight wins outright; otherwise every
 * genre-enriched title is scored on watch state, rank-scaled freshness with
 * a smooth age decay, urgency, time-of-day fit, artwork, metadata, quality
 * and demand — minus a short per-viewer rotation penalty so the billboard
 * turns over without camping. Built for churn: nothing here assumes a
 * title lives longer than a week. Ties resolve in library order (newest
 * first — the backend returns created_at desc), stable and deterministic. */
export function pickSpotlight(
  library: LibraryAsset[],
  continueIds: Set<string>,
  query: string,
  filter: CatalogFilter,
  ctx: SpotlightContext = {},
): LibraryAsset | null {
  if (query.trim() || filter !== "all" || library.length === 0) return null;
  const manual = library.find((a) => a.isSpotlight);
  if (manual) return manual;

  const eligible = library.filter((a) => (a.genres ?? []).some((g) => g.trim()));
  if (eligible.length === 0) return null;

  const libraryIds = new Set(library.map((a) => a.id));
  const watchSet = new Set((ctx.watchlistIds ?? []).filter((id) => libraryIds.has(id)));
  const completedSet = new Set(ctx.completedIds ?? []);
  const urgentSet = new Set(ctx.urgentResumeIds ?? []);
  const nowHour = ctx.nowHour ?? new Date().getHours();
  const nowDay = ctx.nowDay ?? new Date().getDay();
  // Rank-scaled freshness: the shelf is newest-first, so rank 0 is the
  // freshest arrival. Only titles with a known publish timestamp rank —
  // unsynced titles score zero here instead of a noisy default.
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

  let best: LibraryAsset | null = null;
  let bestScore = -Infinity;
  // Cold-start winner tracked alongside: newest arrival by publish time,
  // ties broken by full score. A brand-new profile has zero signals, so
  // raw scoring lets attribute bonuses (one HDR title's +6, a vote edge)
  // outrank newness itself — every fresh account then headlines the same
  // almost-newest title instead of the actual arrival.
  let coldBest: LibraryAsset | null = null;
  let coldBestTs = -Infinity;
  let coldBestScore = -Infinity;
  for (const a of eligible) {
    let s = 0;
    const finished = completedSet.has(a.id);
    // Finished titles sit out: the billboard is for what's next, never a
    // re-run of something already watched to the credits.
    if (finished) s -= 25;
    // Fresh / resumable first: unwatched titles headline, and unfinished
    // ones still beat the resume rail.
    else if (!continueIds.has(a.id)) s += 50;
    // New arrivals headline: rank-scaled (newest = full bonus) with a
    // smooth linear decay to zero at SPOTLIGHT_FRESH_DAYS. Rank does the
    // real work on churn shelves where every title is "new"; decay retires
    // old titles that somehow linger.
    if (!finished && typeof ctx.publishedAt?.[a.id] === "number") {
      const rankFactor = ranked.length > 1 ? 1 - (rankOf.get(a.id) ?? rankDenom) / rankDenom : 1;
      const ageDays = Math.max(0, (now - ctx.publishedAt[a.id]) / 86400000);
      const decay = Math.max(0, 1 - ageDays / SPOTLIGHT_FRESH_DAYS);
      s += Math.round(25 * rankFactor * decay);
    }
    // Urgency resume: nearly finished and still in the library outranks
    // even fresh arrivals — finish it before it's gone.
    if (!finished && urgentSet.has(a.id)) s += 30;
    // Artwork readiness: a hero without a wide backdrop falls apart.
    // Deliberately lighter than newness — a fresh title with a poster
    // must beat a fully-dressed catalogue title.
    if (a.backdropUrl) s += 20;
    if (a.titleTreatmentUrl) s += 20;
    if (a.posterUrl) s += 8;
    // Metadata depth: full synopsis sells the billboard.
    const syn = (a.synopsis ?? "").trim();
    if (syn.length > 40) s += 10;
    else if (syn.length > 0) s += 4;
    // Audience proof + freshness.
    if (typeof a.voteAverage === "number" && Number.isFinite(a.voteAverage)) {
      s += Math.max(0, Math.min(16, (a.voteAverage - 6) * 4));
    }
    if (typeof a.releaseYear === "number" && Number.isFinite(a.releaseYear)) {
      const age = currentYear - a.releaseYear;
      if (age <= 0) s += 12;
      else if (age <= 2) s += 10;
      else if (age <= 5) s += 6;
      else if (age <= 10) s += 3;
    }
    // Showcase pixels: 4K / HDR / surround earn the big canvas.
    const res = a.quality?.resolution ?? "";
    if (res.includes("2160") || res.includes("4K")) s += 8;
    if (a.quality?.dolbyVision || a.quality?.hdr) s += 6;
    if ((a.quality?.audioChannels ?? 0) >= 6 || (a.quality?.audioLabel ?? "").includes("5.1")) s += 3;
    // Time-of-day fit: a 3-hour epic at 1am is a bad pick, a tight
    // 90-minute title is perfect. Prime-time epics get a small nod.
    if (typeof a.runtimeMin === "number" && a.runtimeMin > 0) {
      const late = nowHour >= 22 || nowHour < 5;
      if (late) {
        if (a.runtimeMin > 150) s -= 15;
        else if (a.runtimeMin <= 105) s += 10;
      } else if (nowHour >= 18 && nowHour < 22 && a.runtimeMin > 150) {
        s += 5;
      }
    }
    // Day-of-week mood curations: aligns the headline vibe with weekly lifestyle rhythms.
    const genreNames = (a.genres ?? []).map((g) => g.toLowerCase().trim());
    if (nowDay === 5 || nowDay === 6) {
      // Friday & Saturday — "Weekend Movie Night" (Action, Sci-Fi, Thriller, Adventure spectacle)
      if (genreNames.some((g) => g === "action" || g === "adventure" || g === "science fiction" || g === "thriller")) {
        s += 14;
      }
    } else if (nowDay === 0) {
      // Sunday — "Sunday Reset / Chill" (Comedy, Animation, Family, Drama comfort watches)
      if (genreNames.some((g) => g === "comedy" || g === "animation" || g === "family" || g === "drama")) {
        s += 14;
      }
    } else {
      // Monday through Thursday — "Weekday Evenings" (Mystery, Crime, Documentary focus & intrigue)
      if (genreNames.some((g) => g === "mystery" || g === "crime" || g === "documentary")) {
        s += 10;
      }
    }
    // Demand: the viewer's own watchlist votes for its headliner.
    if (watchSet.has(a.id)) s += 12;
    // Rotation: recently headlined titles sit out (per-viewer Convex
    // history). Short window on purpose — on churn shelves yesterday's
    // hero may be gone tomorrow, so the penalty stays small and expires
    // fast, always capped below the freshness bonus.
    // Same-day picks carry no penalty — the recording write lands while
    // the hero is on screen, and penalizing it would demote the hero
    // under itself and cascade through the library on every mount.
    const last = lastPickAt.get(a.id);
    if (last != null) {
      const days = (now - last) / 86400000;
      if (days < 1) {
        // Stable today — see comment above.
      } else if (days < 2) s -= 40;
      else if (days < 5) s -= 15;
    }
    if (s > bestScore) {
      bestScore = s;
      best = a;
    }
    const ts = typeof ctx.publishedAt?.[a.id] === "number" ? (ctx.publishedAt?.[a.id] as number) : -Infinity;
    // Fresh-only timestamp for the cold-start race: ancient "newest" titles
    // (decay fully expired) don't qualify — without this, a 60-day-old
    // shelf would headline on newness alone instead of scoring.
    let coldTs = -Infinity;
    if (ts > -Infinity) {
      const ageDays = Math.max(0, (now - ts) / 86400000);
      if (ageDays < SPOTLIGHT_FRESH_DAYS) coldTs = ts;
    }
    if (coldTs > coldBestTs || (coldTs === coldBestTs && s > coldBestScore)) {
      coldBestTs = coldTs;
      coldBestScore = s;
      coldBest = a;
    }
  }
  // Cold start (no finished, resumed, watchlisted or previously picked
  // titles): the newest arrival headlines, full stop. Everything else
  // keeps the scored order above.
  if (
    coldBest &&
    completedSet.size === 0 &&
    continueIds.size === 0 &&
    watchSet.size === 0 &&
    (ctx.recentPicks ?? []).length === 0
  ) {
    return coldBest;
  }
  return best;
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
