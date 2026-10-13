import { describe, expect, it } from "vitest";

import { affinityRank, heroReasons, tasteHeadline } from "../../lib/taste-profile";
import type { LibraryAsset } from "../../types/v3";

function asset(overrides: Partial<LibraryAsset> = {}): LibraryAsset {
  return {
    id: "a1",
    title: "Dune",
    durationSeconds: 9394,
    posterUrl: null,
    masterManifestUrl: "/media/a1/master.m3u8",
    genres: ["Science Fiction"],
    ...overrides,
  } as LibraryAsset;
}

describe("taste-profile", () => {
  it("ranks by affinity and skips finished or vectorless titles", () => {
    const lib = [
      asset({ id: "a", embedding: [1, 0, 0, 0] }),
      asset({ id: "b", embedding: [0, 1, 0, 0] }),
      asset({ id: "c" }),
    ];
    const ranked = affinityRank(lib, [1, 0, 0, 0], 3, new Set(["b"]));
    expect(ranked.map((m) => m.asset.id)).toEqual(["a"]);
    expect(ranked[0].affinity).toBe(1);
  });

  it("returns empty without a taste vector", () => {
    expect(affinityRank([asset()], undefined)).toEqual([]);
  });

  it("writes headlines from top shelves", () => {
    const lib = [
      asset({ id: "a", embedding: [1, 0], thematicRails: ["Historical Epic"] }),
      asset({ id: "b", embedding: [0.9, 0.1], thematicRails: ["Documentary"] }),
    ];
    const ranked = affinityRank(lib, [1, 0], 3);
    expect(tasteHeadline(ranked, 2)).toBe("Drawn to Historical Epic & Documentary");
    expect(tasteHeadline(ranked, 0)).toBeNull();
  });

  it("humanizes hero reasons, positives first", () => {
    const reasons = heroReasons([
      { key: "artwork", label: "x", points: 20 },
      { key: "watch", label: "y", points: -25 },
      { key: "affinity", label: "z", points: 42 },
    ]);
    expect(reasons).toEqual(["Matches your taste", "Showcase presentation"]);
  });
});
