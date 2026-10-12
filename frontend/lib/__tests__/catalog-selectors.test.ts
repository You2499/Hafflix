import { describe, expect, it } from "vitest";

import {
  etaLabel,
  filterTitles,
  groupTitlesByGenre,
  pickProcessingSpotlight,
  pickSpotlight,
  pickSpotlightSlate,
  remainingLabel,
  scoreSpotlightCandidate,
  sortTitles,
  tasteAffinity01,
  viewerDuration,
  viewerTasteCentroid,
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

  it("groups titles by genre, busiest first with alphabetical tiebreak", () => {
    const lib = [
      asset({ id: "a", title: "A", genres: ["Action", "Drama"] }),
      asset({ id: "b", title: "B", genres: ["Drama"] }),
      asset({ id: "c", title: "C", genres: ["Action", "Action ", " "] }),
      asset({ id: "d", title: "D" }),
    ];
    const rows = groupTitlesByGenre(lib, "recent");
    expect(rows.map((r) => r.genre)).toEqual(["Action", "Drama"]);
    expect(rows[0].assets.map((a) => a.id)).toEqual(["a", "c"]);
    expect(rows[1].assets.map((a) => a.id)).toEqual(["a", "b"]);
    // Genre-less titles appear nowhere; empty library yields no rows.
    expect(groupTitlesByGenre([asset({ genres: [] })], "recent")).toEqual([]);
    expect(groupTitlesByGenre([], "recent")).toEqual([]);
  });

  it("sorts within each genre row", () => {
    const lib = [
      asset({ id: "a", title: "Zulu", genres: ["Drama"] }),
      asset({ id: "b", title: "Heat", genres: ["Drama"] }),
    ];
    expect(groupTitlesByGenre(lib, "title")[0].assets.map((a) => a.id)).toEqual(["b", "a"]);
    expect(groupTitlesByGenre(lib, "recent")[0].assets.map((a) => a.id)).toEqual(["a", "b"]);
  });

  it("picks spotlight for ready libraries and unwatched titles", () => {
    const lib = Array.from({ length: 6 }, (_, i) => asset({ id: `m${i}`, genres: ["Drama"] }));
    expect(pickSpotlight(lib, new Set(), "", "all")?.id).toBe("m0");
    expect(pickSpotlight(lib, new Set(["m0"]), "", "all")?.id).toBe("m1");
    expect(pickSpotlight(lib.slice(0, 1), new Set(), "", "all")?.id).toBe("m0");
    expect(pickSpotlight(lib, new Set(), "dune", "all")).toBeNull();
    expect(pickSpotlight(lib, new Set(), "", "4k")).toBeNull();
  });

  it("picks processing spotlight for active jobs", () => {
    const jobs = [
      { id: "j1", assetId: "a1", title: "Tony", status: "RUNNING" as const, currentStage: "VIDEO" as const, progressPercent: 50, etaSeconds: 300, elapsedSeconds: 300, createdAt: "", playable: false, posterUrl: null },
    ];
    expect(pickProcessingSpotlight(jobs, "", "all")?.id).toBe("j1");
    expect(pickProcessingSpotlight(jobs, "search", "all")).toBeNull();
    expect(pickProcessingSpotlight(jobs, "", "4k")).toBeNull();
  });

  it("spotlight v2 scores artwork, demand and rotation", () => {
    const noArt = asset({ id: "n", genres: ["Drama"] });
    const art = asset({
      id: "a",
      genres: ["Drama"],
      backdropUrl: "/b.jpg",
      posterUrl: "/p.jpg",
      titleTreatmentUrl: "/t.png",
      synopsis: "A long synopsis that sells the billboard well beyond forty characters.",
    });
    expect(pickSpotlight([noArt, art], new Set(), "", "all")?.id).toBe("a");

    const w1 = asset({ id: "w1", genres: ["Drama"] });
    const w2 = asset({ id: "w2", genres: ["Drama"] });
    expect(pickSpotlight([w1, w2], new Set(), "", "all", { watchlistIds: ["w2"] })?.id).toBe("w2");

    const r1 = asset({ id: "r1", genres: ["Drama"] });
    const r2 = asset({ id: "r2", genres: ["Drama"] });
    const yesterday = Date.now() - 2 * 86400000;
    expect(
      pickSpotlight([r1, r2], new Set(), "", "all", {
        recentPicks: [{ assetId: "r1", pickedAt: yesterday }],
      })?.id,
    ).toBe("r2");

    const m = asset({ id: "m", genres: ["Drama"], isSpotlight: true });
    expect(pickSpotlight([art, m], new Set(), "", "all")?.id).toBe("m");
  });

  it("sits finished titles out and headlines fresh arrivals", () => {    const hour = 15;
    const done = asset({ id: "d", genres: ["Drama"] });
    const next = asset({ id: "n", genres: ["Drama"] });
    expect(
      pickSpotlight([done, next], new Set(), "", "all", { completedIds: ["d"], nowHour: hour })?.id,
    ).toBe("n");

    const now = Date.now();
    const at = (daysAgo: number) => now - daysAgo * 86400000;
    const stale = asset({ id: "s", genres: ["Drama"] });
    const fresh = asset({ id: "f", genres: ["Drama"] });
    const ctxBothStarted = {
      publishedAt: { s: at(60), f: at(1) },
      nowHour: hour,
    };
    // Fresh + started still beats a stale resume.
    expect(
      pickSpotlight([stale, fresh], new Set(["s", "f"]), "", "all", ctxBothStarted)?.id,
    ).toBe("f");
    // Fresh + unwatched beats everything.
    expect(
      pickSpotlight([stale, fresh], new Set(["s"]), "", "all", ctxBothStarted)?.id,
    ).toBe("f");
    // Rank, not the flat window: two fresh titles, newest wins.
    const older = asset({ id: "o", genres: ["Drama"] });
    const newer = asset({ id: "w", genres: ["Drama"] });
    expect(
      pickSpotlight([older, newer], new Set(), "", "all", {
        publishedAt: { o: at(3), w: at(1) },
        nowHour: hour,
      })?.id,
    ).toBe("w");
    // Decay retires lingerers: 60-day-old "newest" earns nothing.
    expect(
      pickSpotlight([older, newer], new Set(), "", "all", {
        publishedAt: { o: at(90), w: at(60) },
        nowHour: hour,
      })?.id,
    ).toBe("o");
  });

  it("cold-starts brand-new profiles on the newest fresh arrival", () => {
    const now = Date.now();
    const at = (daysAgo: number) => now - daysAgo * 86400000;
    const full = (overrides: Partial<LibraryAsset> = {}) =>
      asset({
        genres: ["Drama"],
        posterUrl: "/p.jpg",
        titleTreatmentUrl: "/t.png",
        synopsis: "A long synopsis that sells the billboard well beyond forty characters.",
        ...overrides,
      });
    // The almost-newest carries every attribute bonus (HDR + top votes);
    // a signal-less profile must still headline the actual arrival.
    const almost = full({
      id: "almost",
      voteAverage: 9.5,
      quality: {
        resolution: "2160p",
        hdr: "HDR10",
        dolbyVision: false,
        audioChannels: 6,
        audioLabel: "5.1",
        fps: 24,
        languages: ["en"],
      },
    });
    const arrival = full({ id: "arrival", voteAverage: 6.6 });
    const library = [almost, arrival];
    const ctx = { publishedAt: { almost: at(3), arrival: at(0) }, nowHour: 15 };
    expect(pickSpotlight(library, new Set(), "", "all", ctx)?.id).toBe("arrival");
    // Any viewer signal at all restores full scoring.
    expect(
      pickSpotlight(library, new Set(["arrival"]), "", "all", ctx)?.id,
    ).toBe("almost");
  });

  it("boosts urgent resumes and fits time of day", () => {
    const hour = 15;
    const a = asset({ id: "a", genres: ["Drama"] });
    const b = asset({ id: "b", genres: ["Drama"] });
    // Nearly-finished resume outranks an equal rival.
    expect(
      pickSpotlight([a, b], new Set(["a", "b"]), "", "all", {
        urgentResumeIds: ["b"],
        nowHour: hour,
      })?.id,
    ).toBe("b");
    // Late night: the 3-hour epic loses to the tight title.
    const epic = asset({ id: "e", genres: ["Drama"], runtimeMin: 200 });
    const tight = asset({ id: "t", genres: ["Drama"], runtimeMin: 95 });
    expect(
      pickSpotlight([epic, tight], new Set(), "", "all", { nowHour: 23 })?.id,
    ).toBe("t");
    // Prime time: the epic wins back the nod.
    expect(
      pickSpotlight([epic, tight], new Set(), "", "all", { nowHour: 20 })?.id,
    ).toBe("e");
  });

  it("rotates recent headliners on a short window", () => {
    const hour = 15;
    const r1 = asset({ id: "r1", genres: ["Drama"] });
    const r2 = asset({ id: "r2", genres: ["Drama"] });
    const dayAgo = Date.now() - 1.5 * 86400000;
    expect(
      pickSpotlight([r1, r2], new Set(), "", "all", {
        recentPicks: [{ assetId: "r1", pickedAt: dayAgo }],
        nowHour: hour,
      })?.id,
    ).toBe("r2");
    // Ten days ago: penalty expired, library order wins.
    const old = Date.now() - 10 * 86400000;
    expect(
      pickSpotlight([r1, r2], new Set(), "", "all", {
        recentPicks: [{ assetId: "r1", pickedAt: old }],
        nowHour: hour,
      })?.id,
    ).toBe("r1");
  });

  it("skips genre-less titles for the spotlight", () => {
    const lib = Array.from({ length: 6 }, (_, i) => asset({ id: `m${i}` }));
    expect(pickSpotlight(lib, new Set(), "", "all")).toBeNull();
    const mixed = [...lib.slice(0, 5), asset({ id: "g", genres: ["Comedy"] })];
    expect(pickSpotlight(mixed, new Set(), "", "all")?.id).toBe("g");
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

  it("applies day-of-week mood curations to match weekly lifestyle rhythms", () => {
    const action = asset({ id: "act", genres: ["Action"] });
    const comedy = asset({ id: "com", genres: ["Comedy"] });
    const mystery = asset({ id: "mys", genres: ["Mystery"] });

    // Friday (day 5) & Saturday (day 6) boost Action / Weekend Movie Night
    expect(pickSpotlight([action, comedy], new Set(), "", "all", { nowDay: 5, nowHour: 20 })?.id).toBe("act");
    expect(pickSpotlight([action, comedy], new Set(), "", "all", { nowDay: 6, nowHour: 20 })?.id).toBe("act");

    // Sunday (day 0) boosts Comedy / Chill Wind-down
    expect(pickSpotlight([action, comedy], new Set(), "", "all", { nowDay: 0, nowHour: 20 })?.id).toBe("com");

    // Weekdays (e.g. Wednesday, day 3) boost Mystery / Crime Intrigue
    expect(pickSpotlight([action, mystery], new Set(), "", "all", { nowDay: 3, nowHour: 20 })?.id).toBe("mys");
  });

  it("upgrades to dynamic thematic micro-rails without title duplication", () => {
    const sciFi = asset({
      id: "sf1",
      title: "Interstellar Space",
      genres: ["Science Fiction"],
      thematic_rails: ["Mind Benders"],
    });
    const heist = asset({
      id: "h1",
      title: "The Gold Vault",
      genres: ["Action", "Crime"],
      thematic_rails: ["Adrenaline"],
    });
    const plain = asset({
      id: "p1",
      title: "Plain Drama",
      genres: ["Drama"],
    });

    const rows = groupTitlesByGenre([sciFi, heist, plain], "recent");
    const railTitles = rows.map((r) => r.genre);
    expect(railTitles).toEqual(["Adrenaline", "Drama", "Mind Benders"]);
    expect(rows[0].assets.map((a) => a.id)).toEqual(["h1"]);
    expect(rows[1].assets.map((a) => a.id)).toEqual(["p1"]);
    expect(rows[2].assets.map((a) => a.id)).toEqual(["sf1"]);
  });

  it("boosts candidate titles aligned with persistent viewer taste vector", () => {
    // 4-dimensional normalized mock vectors for test clarity
    const sciFiVector = [0.9, 0.4, 0.1, 0.0];
    const romanceVector = [0.0, 0.1, 0.4, 0.9];
    // Viewer who loves mind-bending sci-fi
    const viewerTaste = [0.95, 0.3, 0.05, 0.0];

    const sciFiMovie = asset({
      id: "scifi-hero",
      genres: ["Science Fiction"],
      embedding: sciFiVector,
    });
    const romanceMovie = asset({
      id: "romance-hero",
      genres: ["Romance"],
      embedding: romanceVector,
    });

    // Without taste vector, tiebreak or default scoring rules
    // With taste vector, sci-fi candidate receives high affinity boost and wins spotlight
    const pick = pickSpotlight([romanceMovie, sciFiMovie], new Set(), "", "all", {
      viewerTasteVector: viewerTaste,
      nowDay: 2,
      nowHour: 14,
    });
    expect(pick?.id).toBe("scifi-hero");
  });

  it("smartly ranks genre rails using taste vectors, watchlist demand, and temporal fit", () => {
    const actionMovie = asset({
      id: "act-1",
      title: "Speed Trap",
      genres: ["Action"],
      thematic_rails: ["High Octane"],
      embedding: [0.9, 0.4, 0.1, 0.0],
    });
    const dramaMovie = asset({
      id: "dra-1",
      title: "Quiet Life",
      genres: ["Drama"],
      thematic_rails: ["Human Stories"],
      embedding: [0.1, 0.1, 0.9, 0.4],
    });
    const horrorMovie = asset({
      id: "hor-1",
      title: "The Cellar",
      genres: ["Horror"],
      thematic_rails: ["Dark Suspense"],
      embedding: [0.2, 0.8, 0.1, 0.5],
    });

    // 1. Viewer whose taste vector aligns with drama
    const dramaViewer = [0.05, 0.1, 0.95, 0.3];
    const tasteRows = groupTitlesByGenre([actionMovie, dramaMovie, horrorMovie], "recent", {
      viewerTasteVector: dramaViewer,
    });
    expect(tasteRows[0].genre).toBe("Human Stories");

    // 2. Watchlist demand moves Action to #1
    const watchRows = groupTitlesByGenre([actionMovie, dramaMovie, horrorMovie], "recent", {
      watchlistIds: ["act-1"],
    });
    expect(watchRows[0].genre).toBe("High Octane");

    // 3. Late Night temporal fit boosts Dark Suspense
    const nightRows = groupTitlesByGenre([actionMovie, dramaMovie, horrorMovie], "recent", {
      nowHour: 23,
    });
    expect(["Dark Suspense", "High Octane"]).toContain(nightRows[0].genre);
  });

  it("scores hero candidates with parts that sum to the slate total", () => {
    const lib = [
      asset({ id: "m0", genres: ["Action"], voteAverage: 8.4 }),
      asset({ id: "m1", genres: ["Drama"], voteAverage: 6.0 }),
    ];
    const ctx = { publishedAt: { m0: Date.now() - 86400000, m1: Date.now() - 86400000 } };
    const slate = pickSpotlightSlate(lib, new Set(), "", "all", ctx);
    expect(slate.map((a) => a.id)).toEqual(["m0", "m1"]);
    for (const a of lib) {
      const scored = scoreSpotlightCandidate(a, lib, new Set(), ctx);
      const partSum = scored.parts.reduce((sum, p) => sum + p.points, 0);
      expect(scored.total).toBe(partSum);
      expect(scored.finished).toBe(false);
    }
    const scored0 = scoreSpotlightCandidate(lib[0], lib, new Set(), ctx);
    expect(scored0.parts.some((p) => p.key === "affinity")).toBe(false);
    // Taste affinity path: matched-length vectors add an affinity part.
    const tasteCtx = { ...ctx, viewerTasteVector: [1, 0, 0, 0] };
    const withVec = asset({ id: "t", genres: ["Action"], embedding: [1, 0, 0, 0] });
    const scoredT = scoreSpotlightCandidate(withVec, [withVec], new Set(), tasteCtx);
    expect(scoredT.parts.some((p) => p.key === "affinity" && p.points === 50)).toBe(true);
  });

  it("builds viewer taste centroids and clamps affinity", () => {
    expect(viewerTasteCentroid([])).toBeUndefined();
    const centroid = viewerTasteCentroid([[1, 0], [0, 1]]);
    expect(centroid).toBeDefined();
    const norm = Math.sqrt(centroid!.reduce((s, x) => s + x * x, 0));
    expect(norm).toBeCloseTo(1, 5);
    expect(tasteAffinity01([1, 0], [1, 0])).toBe(1);
    expect(tasteAffinity01([1, 0], [-1, 0])).toBe(0);
    expect(tasteAffinity01([1], [1, 0])).toBe(0);
  });
});

