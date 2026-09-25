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

/** Curated hero: manual admin spotlight takes highest priority, falling back to first unwatched title enriched with TMDB genres. */
export function pickSpotlight(
  library: LibraryAsset[],
  continueIds: Set<string>,
  query: string,
  filter: CatalogFilter,
): LibraryAsset | null {
  if (query.trim() || filter !== "all" || library.length === 0) return null;
  const manual = library.find((a) => a.isSpotlight);
  if (manual) return manual;

  const eligible = library.filter((a) => (a.genres ?? []).some((g) => g.trim()));
  if (eligible.length === 0) return null;
  return eligible.find((a) => !continueIds.has(a.id)) ?? eligible[0] ?? null;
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
