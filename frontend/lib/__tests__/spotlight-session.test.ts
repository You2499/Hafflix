import { beforeEach, describe, expect, it } from "vitest";
import {
  clearActiveSessionHero,
  consumePlayerExit,
  getActiveSessionHero,
  recordPlayerExit,
  setActiveSessionHero,
} from "../spotlight-session";
import { pickSpotlight, pickSpotlightSlate } from "../catalog-selectors";
import type { LibraryAsset } from "../../types/v3";

function testAsset(id: string, title: string, overrides: Partial<LibraryAsset> = {}): LibraryAsset {
  return {
    id,
    title,
    durationSeconds: 7200,
    posterUrl: null,
    masterManifestUrl: `/media/${id}/master.m3u8`,
    quality: {
      resolution: "2160p",
      hdr: null,
      dolbyVision: false,
      audioChannels: 6,
      audioLabel: "5.1",
      fps: 24,
      languages: ["en"],
    },
    genres: ["Action", "Drama"],
    runtimeMin: 120,
    ...overrides,
  };
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, val: string) => store.set(key, String(val)),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    length: store.size,
  };
}

describe("spotlight-session", () => {
  beforeEach(() => {
    const memStorage = createMemoryStorage();
    (globalThis as unknown as { sessionStorage: Storage }).sessionStorage = memStorage;
    (globalThis as unknown as { window?: { sessionStorage: Storage } }).window = {
      sessionStorage: memStorage,
    };
  });

  it("stores and retrieves active hero per viewer and tab", () => {
    expect(getActiveSessionHero("u1", "home")).toBeNull();

    setActiveSessionHero("u1", "home", "asset-1");
    expect(getActiveSessionHero("u1", "home")).toBe("asset-1");

    // Different tab or viewer is isolated
    expect(getActiveSessionHero("u1", "movies")).toBeNull();
    expect(getActiveSessionHero("u2", "home")).toBeNull();

    setActiveSessionHero("u1", "movies", "asset-2");
    expect(getActiveSessionHero("u1", "movies")).toBe("asset-2");
    expect(getActiveSessionHero("u1", "home")).toBe("asset-1");

    clearActiveSessionHero("u1", "home");
    expect(getActiveSessionHero("u1", "home")).toBeNull();
    expect(getActiveSessionHero("u1", "movies")).toBe("asset-2");
  });

  it("records and consumes player exit once", () => {
    expect(consumePlayerExit()).toBeNull();

    recordPlayerExit("movie-alpha");
    expect(consumePlayerExit()).toBe("movie-alpha");

    // Once consumed, subsequent reads return null
    expect(consumePlayerExit()).toBeNull();
  });
});

describe("spotlight slate and candidate demotion", () => {
  const m1 = testAsset("m1", "Movie One", { voteAverage: 8.5 });
  const m2 = testAsset("m2", "Movie Two", { voteAverage: 8.0 });
  const m3 = testAsset("m3", "Movie Three", { voteAverage: 7.5 });
  const lib = [m1, m2, m3];

  it("returns candidates ranked in a slate", () => {
    const slate = pickSpotlightSlate(lib, new Set(), "", "all");
    expect(slate.map((a) => a.id)).toEqual(["m1", m2.id, m3.id]);
    expect(pickSpotlight(lib, new Set(), "", "all")?.id).toBe("m1");
  });

  it("demotes recentlyWatchedId so player return rotates to next candidate", () => {
    const rotatedHero = pickSpotlight(lib, new Set(), "", "all", {
      recentlyWatchedId: "m1",
    });
    // m1 was watched and demoted, so m2 should take the spotlight
    expect(rotatedHero?.id).toBe("m2");
  });

  it("demotes excludedHeroId when forcing advancement", () => {
    const rotatedHero = pickSpotlight(lib, new Set(), "", "all", {
      excludedHeroId: "m1",
    });
    expect(rotatedHero?.id).toBe("m2");
  });

  it("prioritizes episodic or series titles on shows tab", () => {
    const show = testAsset("s1", "Docuseries", { genres: ["Documentary", "Series"], runtimeMin: 50 });
    const movie = testAsset("mov1", "Blockbuster", { genres: ["Action"], runtimeMin: 140, voteAverage: 9.0 });
    const mixed = [movie, show];

    const showHero = pickSpotlight(mixed, new Set(), "", "all", { tab: "shows" });
    expect(showHero?.id).toBe("s1");

    const movieHero = pickSpotlight(mixed, new Set(), "", "all", { tab: "movies" });
    expect(movieHero?.id).toBe("mov1");
  });
});
