import { describe, it, expect } from "vitest";
import { evaluatePasswordEntropy } from "../password-entropy";

describe("evaluatePasswordEntropy", () => {
  it("returns score 0 for empty password", () => {
    const result = evaluatePasswordEntropy("");
    expect(result.score).toBe(0);
    expect(result.label).toBe("Very Weak");
  });

  it("rates common passwords as weak", () => {
    const result = evaluatePasswordEntropy("password123");
    expect(result.score).toBeLessThanOrEqual(1);
    expect(result.warning).toBeDefined();
  });

  it("rates high-entropy passwords as strong", () => {
    const result = evaluatePasswordEntropy("HafflixCinema2026!#UltraSecure");
    expect(result.score).toBeGreaterThanOrEqual(3);
    expect(result.label).toMatch(/Good|Strong/);
  });
});

describe("Username validation rules", () => {
  const isValidUsername = (u: string) => {
    const clean = u.trim().toLowerCase();
    return clean.length >= 3 && clean.length <= 20 && /^[a-zA-Z0-9_]+$/.test(clean);
  };

  it("validates valid usernames correctly", () => {
    expect(isValidUsername("udit")).toBe(true);
    expect(isValidUsername("sourav_99")).toBe(true);
    expect(isValidUsername("gagan")).toBe(true);
  });

  it("rejects too short or too long usernames", () => {
    expect(isValidUsername("ab")).toBe(false);
    expect(isValidUsername("a".repeat(21))).toBe(false);
  });

  it("rejects usernames with spaces or special characters", () => {
    expect(isValidUsername("user name")).toBe(false);
    expect(isValidUsername("user@name")).toBe(false);
    expect(isValidUsername("user-name")).toBe(false);
  });
});

import { buildMarqueeTracks } from "../marquee";

describe("buildMarqueeTracks poster repetition & loop geometry", () => {
  const tracksDef = [
    { id: "t1", offset: 0, className: "animate-marquee-track-1" },
    { id: "t2", offset: 3, className: "animate-marquee-track-2" },
    { id: "t3", offset: 6, className: "animate-marquee-track-3" },
    { id: "t4", offset: 2, className: "animate-marquee-track-4" },
    { id: "t5", offset: 5, className: "animate-marquee-track-5" },
  ];

  it("never produces adjacent duplicate posters for 3 movies (the Spider-Man bug)", () => {
    const movies = ["Spider-Man", "The Invite", "The Uprising"];
    const tracks = buildMarqueeTracks(movies, tracksDef, 10);

    expect(tracks.length).toBe(5);

    for (const track of tracks) {
      // Must have enough items to span wide screens
      expect(track.items.length).toBeGreaterThanOrEqual(10);

      // Simulate the 3-set infinite marquee loop (copy a, copy b, copy c)
      const looped = [...track.items, ...track.items, ...track.items];
      for (let i = 0; i < looped.length - 1; i++) {
        expect(looped[i]).not.toBe(looped[i + 1]);
      }
    }

    // Verify row 2 does not have two Spider-Mans side-by-side
    const row2 = tracks[1].items;
    for (let i = 0; i < row2.length - 1; i++) {
      expect(row2[i]).not.toBe(row2[i + 1]);
    }
  });

  it("staggers adjacent rows so they do not start with the same movie", () => {
    const movies = ["Spider-Man", "The Invite", "The Uprising"];
    const tracks = buildMarqueeTracks(movies, tracksDef, 10);

    for (let i = 0; i < tracks.length - 1; i++) {
      expect(tracks[i].items[0]).not.toBe(tracks[i + 1].items[0]);
    }
  });

  it("never produces adjacent duplicate posters across various catalog sizes (2, 4, 5)", () => {
    for (const count of [2, 4, 5, 7]) {
      const movies = Array.from({ length: count }, (_, i) => `Movie-${i}`);
      const tracks = buildMarqueeTracks(movies, tracksDef, 10);

      for (const track of tracks) {
        const looped = [...track.items, ...track.items, ...track.items];
        for (let i = 0; i < looped.length - 1; i++) {
          expect(looped[i]).not.toBe(looped[i + 1]);
        }
      }
    }
  });

  it("handles empty movie list gracefully", () => {
    const tracks = buildMarqueeTracks([], tracksDef, 10);
    expect(tracks.length).toBe(5);
    for (const track of tracks) {
      expect(track.items).toEqual([]);
    }
  });
});


