import { describe, expect, it } from "vitest";

import {
  agreementOf,
  scoreTunerRow,
  wilsonLowerBound,
  type TunerRadarRow,
} from "../../lib/acquisition";

function row(overrides: Partial<TunerRadarRow> = {}): TunerRadarRow {
  return {
    tmdb_id: 1,
    title: "Test Film",
    status: "ranked",
    likes: 3,
    nots: 1,
    demand: 2,
    wilson: 0.3,
    affinity: 0.42,
    credibility: 0.5,
    novelty: 0.61,
    voters: 4,
    ...overrides,
  };
}

describe("acquisition v2 (tuner-only)", () => {
  it("scores demand as likes minus nots with audit reasons", () => {
    const fit = scoreTunerRow(row());
    expect(fit.excluded).toBe(false);
    expect(fit.score).toBe(2);
    expect(fit.reasons.some((r) => r.includes("3 likes"))).toBe(true);
    expect(fit.reasons.some((r) => r.includes("sure"))).toBe(true);
    expect(fit.reasons.some((r) => r.includes("taste"))).toBe(true);
  });

  it("wilson bounds confidence without priors", () => {
    expect(wilsonLowerBound(0, 0)).toBe(0);
    const few = wilsonLowerBound(1, 1);
    const many = wilsonLowerBound(100, 100);
    expect(many).toBeGreaterThan(few);
    expect(few).toBeGreaterThanOrEqual(0);
    expect(many).toBeLessThanOrEqual(1);
  });

  it("handles negative demand as more passes than likes", () => {
    const fit = scoreTunerRow(row({ likes: 1, nots: 4, demand: -3 }));
    expect(fit.score).toBe(-3);
    expect(fit.reasons.some((r) => r.includes("4 passes"))).toBe(true);
  });

  it("reads agreement in plain words", () => {
    expect(agreementOf(0, 0)).toBe("Only vote so far");
    expect(agreementOf(1, 0)).toBe("Only vote so far");
    expect(agreementOf(5, 0)).toBe("Everyone agrees (5–0)");
    expect(agreementOf(2, 2)).toBe("Split down the middle");
    expect(agreementOf(3, 1)).toBe("Leaning");
    expect(agreementOf(4, 1)).toBe("Mostly agree");
    expect(scoreTunerRow(row()).reasons.some((r) => r.includes("Leaning"))).toBe(true);
  });
});
