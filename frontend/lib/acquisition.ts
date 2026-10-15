/**
 * Acquisition Radar v2 — Tuner votes ONLY. No catalog seeds, no fixed weights.
 *
 * Every column is data-derived:
 * - demand = likes − nots (direct evidence)
 * - wilson = Wilson lower-bound on like-rate (confidence, dynamic)
 * - affinity = mean cosine to voter preference vectors (server Rocchio)
 * - credibility = total / (total + median_total) (dynamic median, no constant)
 * - novelty = max cosine distance to catalog (dynamic nearest neighbor)
 * Sortable columns — never one blended hardcoded score.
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

export interface TunerRadarRow {
  tmdb_id: number;
  title: string;
  /** ranked = has a 256d vector; pending = voted, awaiting embed. */
  status: "ranked" | "pending";
  overview?: string | null;
  release_date?: string | null;
  release_year?: string | number | null;
  genres?: string[];
  likes: number;
  nots: number;
  demand: number;
  wilson: number;
  affinity: number;
  credibility: number;
  novelty: number;
  voters: number;
}

export interface CatalogVersion {
  count: number;
  max_updated_at: string | null;
  etag: string;
}

export interface AcquisitionFit {
  score: number;
  reasons: string[];
  excluded: boolean;
}

/** Wilson score lower bound (95%, z=1.96) — confidence only, no priors. */
export function wilsonLowerBound(likes: number, total: number, z = 1.96): number {
  if (total <= 0) return 0;
  const p = likes / total;
  const denom = 1 + (z * z) / total;
  const center = p + (z * z) / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total));
  return Math.max(0, (center - margin) / denom);
}

/** Plain-words verdict on agreement: unanimous, leaning, or split. */
export function agreementOf(likes: number, nots: number): string {
  const total = likes + nots;
  if (total <= 1) return "Only vote so far";
  const maj = Math.max(likes, nots);
  const min = Math.min(likes, nots);
  if (min === 0) return `Everyone agrees (${maj}–0)`;
  const ratio = min / maj;
  if (ratio >= 0.66) return "Split down the middle";
  if (ratio >= 0.33) return "Leaning";
  return "Mostly agree";
}

/** Plain-word audit trail from Tuner columns — no weights, no jargon, just evidence. */
export function tunerReasons(row: TunerRadarRow): string[] {
  const reasons: string[] = [];
  const likeWord = row.likes === 1 ? "like" : "likes";
  const passWord = row.nots === 1 ? "pass" : "passes";
  reasons.push(`${row.likes} ${likeWord} · ${row.nots} ${passWord}`);
  reasons.push(agreementOf(row.likes, row.nots));
  const voteWord = row.voters === 1 ? "vote" : "votes";
  reasons.push(`${(row.wilson * 100).toFixed(0)}% sure · ${row.voters} ${voteWord}`);
  if (row.affinity !== 0) {
    reasons.push(`Matches viewer taste ${row.affinity >= 0 ? "+" : ""}${row.affinity.toFixed(2)}`);
  } else {
    reasons.push("Taste ranking pending");
  }
  if (row.novelty !== 0) {
    reasons.push(`New to our catalog ${row.novelty.toFixed(2)}`);
  } else {
    reasons.push("Catalog check pending");
  }
  return reasons;
}

/**
 * Tuner-only fit. score = demand (likes − nots, raw data) so default order
 * matches direct evidence; wilson/affinity/novelty are sort columns, never
 * blended with fixed coefficients.
 */
export function scoreTunerRow(row: TunerRadarRow): AcquisitionFit {
  return { score: row.demand, reasons: tunerReasons(row), excluded: false };
}

/**
 * @deprecated v1 catalog scorer removed. Kept as a thin guard so stale
 * imports fail loudly instead of silently ranking on hardcoded weights.
 */
export function scoreAcquisitionCandidate(): AcquisitionFit {
  throw new Error("scoreAcquisitionCandidate v1 removed — use scoreTunerRow (Radar v2, Tuner-only)");
}
