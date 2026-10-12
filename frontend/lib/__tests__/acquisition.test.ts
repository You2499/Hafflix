import { describe, expect, it } from "vitest";

import {
  scoreAcquisitionCandidate,
  type AcquisitionCandidate,
  type GenreDemand,
} from "../../lib/acquisition";

function candidate(overrides: Partial<AcquisitionCandidate> = {}): AcquisitionCandidate {
  return {
    tmdb_id: 1,
    title: "Test Film",
    release_year: 2025,
    overview: "A test.",
    genres: ["Documentary"],
    vote_average: 8.0,
    vote_count: 500,
    directors: ["Jane Doe"],
    cast: [" Somebody"],
    poster_preview_url: null,
    in_catalog: false,
    ...overrides,
  };
}

function demand(): Map<string, GenreDemand> {
  return new Map([
    ["documentary", { genre: "Documentary", completions: 2, queued: 1 }],
    ["action", { genre: "Action", completions: 0, queued: 0 }],
  ]);
}

describe("acquisition", () => {
  it("excludes titles already in the catalog", () => {
    const fit = scoreAcquisitionCandidate(
      candidate({ in_catalog: true }),
      demand(),
      new Set(),
      [],
    );
    expect(fit.excluded).toBe(true);
    expect(fit.score).toBe(-1);
  });

  it("stacks demand, gap, quality, and freshness signals with reasons", () => {
    const fit = scoreAcquisitionCandidate(
      candidate(),
      demand(),
      new Set(["documentary"]),
      [{ shelf: "Documentary", genres: ["Documentary"] }],
      2026,
    );
    // demand 2*8+1*5=21, thin +25, lonely +20, quality (8-6)*5=10, fresh +5
    expect(fit.score).toBe(21 + 25 + 20 + 10 + 5);
    expect(fit.reasons.length).toBeGreaterThanOrEqual(4);
  });

  it("scores genre matching case-insensitively and skips weak votes", () => {
    const fit = scoreAcquisitionCandidate(
      candidate({ genres: ["DOCUMENTARY"], vote_average: 5.0, vote_count: 10, release_year: 1990 }),
      demand(),
      new Set(),
      [],
      2026,
    );
    expect(fit.excluded).toBe(false);
    expect(fit.score).toBe(21);
    expect(fit.reasons.some((r) => r.includes("Audience pull"))).toBe(true);
  });

  it("adds driver attribution on top of signals", () => {
    const fit = scoreAcquisitionCandidate(
      candidate(),
      demand(),
      new Set(["documentary"]),
      [{ shelf: "Documentary", genres: ["Documentary"] }],
      2026,
      [{ label: "Finished 1x: Spider-Man", weight: 10 }],
    );
    expect(fit.score).toBe(21 + 25 + 20 + 10 + 5 + 10);
    expect(fit.reasons.some((r) => r.includes("Finished 1x"))).toBe(true);
  });
});
