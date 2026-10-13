import type { LibraryAsset } from "@/types/v3";

export interface TasteMatch {
  asset: LibraryAsset;
  /** Raw cosine dot product against the taste centroid. */
  dot: number;
  /** Clamped affinity in [0, 1] (same band the hero ranker uses). */
  affinity: number;
}

/** Rank catalog titles by taste affinity, strongest first. */
export function affinityRank(
  library: LibraryAsset[],
  tasteVector: number[] | undefined,
  limit = 3,
  excludeIds: Set<string> = new Set(),
): TasteMatch[] {
  if (!tasteVector || tasteVector.length === 0) return [];
  const out: TasteMatch[] = [];
  for (const asset of library) {
    const vec = asset.embedding;
    if (!vec || vec.length !== tasteVector.length || excludeIds.has(asset.id)) continue;
    let dot = 0;
    for (let i = 0; i < tasteVector.length; i++) dot += tasteVector[i] * vec[i];
    out.push({ asset, dot, affinity: Math.max(0, Math.min(1, (dot - 0.5) / 0.45)) });
  }
  out.sort((a, b) => b.affinity - a.affinity || b.dot - a.dot);
  return out.slice(0, Math.max(0, limit));
}

function primaryShelf(asset: LibraryAsset): string | null {
  const shelf = (asset.thematicRails?.[0] ?? asset.thematic_rails?.[0] ?? "").trim();
  if (shelf) return shelf;
  const genre = (asset.genres ?? []).map((g) => g.trim()).filter(Boolean)[0];
  return genre ?? null;
}

/**
 * One-line taste headline from the top matches, e.g. "Drawn to Historical
 * Epics & Documentaries". Purely presentational — the ranking above is the
 * engineering; this is the taste layer on top.
 */
export function tasteHeadline(topMatches: TasteMatch[], completedCount: number): string | null {
  if (completedCount === 0 || topMatches.length === 0) return null;
  const shelves: string[] = [];
  for (const m of topMatches) {
    const shelf = primaryShelf(m.asset);
    if (shelf && !shelves.some((s) => s.toLowerCase() === shelf.toLowerCase())) {
      shelves.push(shelf);
    }
    if (shelves.length >= 3) break;
  }
  if (shelves.length === 0) return "An eclectic palate";
  if (shelves.length === 1) return `Drawn to ${shelves[0]}`;
  if (shelves.length === 2) return `Drawn to ${shelves[0]} & ${shelves[1]}`;
  return `Drawn to ${shelves[0]}, ${shelves[1]} & ${shelves[2]}`;
}

const REASON_COPY: Record<string, string> = {
  affinity: "Matches your taste",
  watch: "Fresh discovery",
  freshness: "New arrival",
  urgency: "Almost finished",
  artwork: "Showcase presentation",
  metadata: "Rich story",
  rating: "Critically loved",
  recency: "Recent cinema",
  quality: "Premium master",
  circadian: "Right for tonight",
  weekday: "Right for today",
  demand: "On your watchlist",
  rotation: "Back in rotation",
  tab: "Picked for this tab",
};

/** Humanize hero score parts into elegant reason pills (top positive first). */
export function heroReasons(
  parts: Array<{ key: string; label: string; points: number }>,
  limit = 3,
): string[] {
  return parts
    .filter((p) => p.points > 0)
    .sort((a, b) => b.points - a.points)
    .slice(0, Math.max(0, limit))
    .map((p) => REASON_COPY[p.key] ?? p.label);
}
