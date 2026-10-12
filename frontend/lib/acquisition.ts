/**
 * Acquisition radar scoring — which TMDB titles deserve a slot on Hafflix.
 *
 * All inputs are global (whole-catalog / whole-audience), never per-profile:
 * structural gaps (thin genres, lonely shelves), audience demand by genre
 * (completions + watchlist adds across every profile), and TMDB quality
 * signals. Every fired signal becomes a human-readable reason so the score
 * is auditable, not a black box.
 */

export interface AcquisitionCandidate {
  tmdb_id: number;
  title: string;
  release_year: number | null;
  overview: string;
  genres: string[];
  vote_average: number;
  vote_count: number;
  directors: string[];
  cast: string[];
  poster_preview_url: string | null;
  in_catalog: boolean;
}

export interface GenreDemand {
  genre: string;
  completions: number;
  queued: number;
}

export interface LonelyShelf {
  shelf: string;
  genres: string[];
}

export interface AcquisitionDriver {
  label: string;
  weight: number;
}

export interface AcquisitionFit {
  score: number;
  reasons: string[];
  excluded: boolean;
}

const lower = (s: string) => (s || "").toLowerCase().trim();

/**
 * Score one TMDB candidate. Deterministic, no network, fully unit-tested.
 * Genre matching is case-insensitive; demand maps key off the same.
 */
export function scoreAcquisitionCandidate(
  candidate: AcquisitionCandidate,
  demandByGenre: Map<string, GenreDemand>,
  thinGenres: Set<string>,
  lonelyShelves: LonelyShelf[],
  currentYear = new Date().getFullYear(),
  drivers: AcquisitionDriver[] = [],
): AcquisitionFit {
  const reasons: string[] = [];
  if (candidate.in_catalog) {
    return { score: -1, reasons: ["Already in catalog"], excluded: true };
  }

  let score = 0;
  const genres = (candidate.genres ?? []).map(lower).filter(Boolean);

  // 0. Driver attribution: why this title surfaced (viewer behavior, gaps).
  for (const d of drivers) {
    if (d.weight > 0) {
      score += d.weight;
      reasons.push(`${d.label} (+${d.weight})`);
    }
  }

  // 1. Audience demand: completions weigh most, watchlist adds second.
  let bestDemand = 0;
  let bestGenre = "";
  for (const g of genres) {
    const d = demandByGenre.get(g);
    if (!d) continue;
    const pts = d.completions * 8 + d.queued * 5;
    if (pts > bestDemand) {
      bestDemand = pts;
      bestGenre = d.genre;
    }
  }
  if (bestDemand > 0) {
    score += bestDemand;
    reasons.push(`Audience pull: ${bestGenre} (${bestDemand}pts demand)`);
  }

  // 2. Structural gaps: thin genres and lonely-shelf kin.
  const thinHit = genres.find((g) => thinGenres.has(g));
  if (thinHit) {
    score += 25;
    reasons.push(`Fills thin genre: ${thinHit} (+25)`);
  }
  for (const shelf of lonelyShelves) {
    const kin = (shelf.genres ?? []).map(lower);
    if (genres.some((g) => kin.includes(g))) {
      score += 20;
      reasons.push(`Pairs lonely shelf: ${shelf.shelf} (+20)`);
      break;
    }
  }

  // 3. TMDB quality: proven reception, real vote volume, freshness.
  const va = candidate.vote_average ?? 0;
  const vc = candidate.vote_count ?? 0;
  if (va > 0 && vc >= 50) {
    const pts = Math.max(0, Math.min(20, Math.round((va - 6) * 5)));
    if (pts > 0) {
      score += pts;
      reasons.push(`TMDB ${va.toFixed(1)} (${vc.toLocaleString()} votes, +${pts})`);
    }
  }
  if (typeof candidate.release_year === "number" && currentYear - candidate.release_year <= 3) {
    score += 5;
    reasons.push("Fresh release (+5)");
  }

  if (reasons.length === 0) {
    reasons.push("No demand or gap signal — catalog curiosity only");
  }
  return { score, reasons, excluded: false };
}
