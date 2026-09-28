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

/** Extra signals for the v2 Spotlight scorer. All optional — omitted = v1 behavior. */
export interface SpotlightContext {
  /** Current viewer's watchlist asset ids (demand signal). */
  watchlistIds?: string[];
  /** Global recent billboard picks from Convex (rotation signal). */
  recentPicks?: Array<{ assetId: string; pickedAt: number }>;
}

/** Curated hero v2: manual admin spotlight wins outright; otherwise every
 * genre-enriched title is scored on artwork readiness, metadata depth,
 * freshness, quality, demand — minus a recency penalty from the shared
 * Convex pick history so the billboard rotates instead of camping.
 * Ties resolve in library order (stable, deterministic). */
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

  const watchSet = new Set(ctx.watchlistIds ?? []);
  const now = Date.now();
  const lastPickAt = new Map<string, number>();
  for (const p of ctx.recentPicks ?? []) {
    const prev = lastPickAt.get(p.assetId);
    if (prev == null || p.pickedAt > prev) lastPickAt.set(p.assetId, p.pickedAt);
  }
  const currentYear = new Date().getFullYear();

  let best: LibraryAsset | null = null;
  let bestScore = -Infinity;
  for (const a of eligible) {
    let s = 0;
    // Fresh / resumable first: unwatched titles headline.
    if (!continueIds.has(a.id)) s += 50;
    // Artwork readiness: a hero without a wide backdrop falls apart.
    if (a.backdropUrl) s += 30;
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
    // Demand: the viewer's own watchlist votes for its headliner.
    if (watchSet.has(a.id)) s += 12;
    // Rotation: recently headlined titles sit out (shared Convex history).
    // Same-day picks carry no penalty — the recording write lands while
    // the hero is on screen, and penalizing it would demote the hero
    // under itself and cascade through the library on every mount.
    const last = lastPickAt.get(a.id);
    if (last != null) {
      const days = (now - last) / 86400000;
      if (days < 1) {
        // Stable today — see comment above.
      } else if (days < 3) s -= 80;
      else if (days < 7) s -= 40;
      else if (days < 14) s -= 15;
    }
    if (s > bestScore) {
      bestScore = s;
      best = a;
    }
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
