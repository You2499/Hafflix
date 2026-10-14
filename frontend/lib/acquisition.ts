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
  likes: number;
  nots: number;
  demand: number;
  wilson: number;
  affinity: number;
  credibility: number;
  novelty: number;
  voters: number;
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

/** Human-readable audit trail from Tuner columns — no weights, just evidence. */
export function tunerReasons(row: TunerRadarRow): string[] {
  const reasons: string[] = [];
  reasons.push(
    row.demand > 0
      ? `Tuner demand: ${row.likes} like · ${row.nots} pass`
      : row.demand < 0
        ? `Tuner lean: ${row.nots} pass · ${row.likes} like`
        : `Tuner split: ${row.likes} like · ${row.nots} pass`,
  );
  reasons.push(`Confidence ${(row.wilson * 100).toFixed(0)}% Wilson`);
  if (row.voters > 0) reasons.push(`${row.voters} voters · credibility ${(row.credibility * 100).toFixed(0)}%`);
  if (row.affinity !== 0) reasons.push(`Affinity ${row.affinity >= 0 ? "+" : ""}${row.affinity.toFixed(2)} Rocchio`);
  reasons.push(`Novelty ${row.novelty.toFixed(2)} vs catalog`);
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
