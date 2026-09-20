import { describe, expect, it } from "vitest";

import {
  etaLabel,
  filterTitles,
  pickSpotlight,
  remainingLabel,
  sortTitles,
  viewerDuration,
  watchRemaining,
} from "../../lib/catalog-selectors";
import type { LibraryAsset } from "../../types/v3";

function asset(overrides: Partial<LibraryAsset> = {}): LibraryAsset {
  return {
    id: "a1",
    title: "Dune",
    durationSeconds: 9394,
    posterUrl: null,
    masterManifestUrl: "/media/a1/master.m3u8",
    quality: {
      resolution: "2160p",
      hdr: null,
      dolbyVision: false,
      audioChannels: 6,
      audioLabel: "5.1",
      fps: 24,
      languages: ["en"],
    },
    releaseYear: 2024,
    synopsis: "Desert power.",
    ...overrides,
  };
}

describe("catalog-selectors", () => {
  it("filters by text, year, quality and list membership", () => {
    const lib = [asset(), asset({ id: "b2", title: "Heat", releaseYear: 1995 })];
    expect(filterTitles(lib, "dune", "all", [], new Set()).map((a) => a.id)).toEqual(["a1"]);
    expect(filterTitles(lib, "1995", "all", [], new Set()).map((a) => a.id)).toEqual(["b2"]);
    expect(filterTitles(lib, "", "4k", [], new Set())).toHaveLength(2);
    expect(filterTitles(lib, "", "watchlist", ["b2"], new Set())).toEqual([lib[1]]);
    expect(filterTitles(lib, "", "unwatched", [], new Set(["a1"])).map((a) => a.id)).toEqual(["b2"]);
    expect(filterTitles(lib, "", "in-progress", [], new Set(["a1"])).map((a) => a.id)).toEqual(["a1"]);
  });

  it("sorts by title and duration, keeps ingest order for recent", () => {
    const lib = [asset({ title: "Zulu", durationSeconds: 100 }), asset({ title: "Heat", durationSeconds: 9000 })];
    expect(sortTitles(lib, "recent").map((a) => a.title)).toEqual(["Zulu", "Heat"]);
    expect(sortTitles(lib, "title").map((a) => a.title)).toEqual(["Heat", "Zulu"]);
    expect(sortTitles(lib, "duration").map((a) => a.title)).toEqual(["Heat", "Zulu"]);
  });

  it("picks spotlight only for worthy libraries", () => {
    const lib = Array.from({ length: 6 }, (_, i) => asset({ id: `m${i}` }));
    expect(pickSpotlight(lib, new Set(), "", "all")?.id).toBe("m0");
    expect(pickSpotlight(lib, new Set(["m0"]), "", "all")).toBeNull();
    expect(pickSpotlight(lib.slice(0, 5), new Set(), "", "all")).toBeNull();
    expect(pickSpotlight(lib, new Set(), "dune", "all")).toBeNull();
    expect(pickSpotlight(lib, new Set(), "", "4k")).toBeNull();
  });

  it("renders viewer durations without telemetry precision", () => {
    expect(viewerDuration(null)).toBeNull();
    expect(viewerDuration(0)).toBeNull();
    expect(viewerDuration(45)).toBe("45 sec");
    expect(viewerDuration(840)).toBe("14 min");
    expect(viewerDuration(7545)).toBe("2 h 5 min");
    expect(viewerDuration(7200)).toBe("2 h");
  });

  it("buckets ETAs and remaining times", () => {
    expect(etaLabel(null, 50)).toBe("Not ready yet");
    expect(etaLabel(30, 50)).toBe("Ready in under a minute");
    expect(etaLabel(600, 50)).toBe("Ready in about 10 min");
    expect(etaLabel(7200, 50)).toBe("Ready in about 2 h");
    expect(etaLabel(8100, 50)).toBe("Ready in about 2 h 15 min");
    expect(watchRemaining(0, 45)).toBe("Under a minute left");
    expect(watchRemaining(0, 1500)).toBe("25 min left");
    expect(remainingLabel(10, 100)).toBeNull();
    expect(remainingLabel(40, 0)).toBe("Resume");
    expect(remainingLabel(100, 1000)).toBe("Resume · 15 min left");
  });
});
