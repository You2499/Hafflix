import { describe, it, expect, beforeEach } from "vitest";
import { getCachedTint, setCachedTint } from "../useAdaptiveTint";

describe("Adaptive Tint Caching & Harmonization", () => {
  beforeEach(() => {
    // Reset test keys
    setCachedTint("test-key-1", "");
  });

  it("stores and retrieves cached tints accurately", () => {
    expect(getCachedTint("sample-poster-url")).toBeNull();
    setCachedTint("sample-poster-url", "rgb(240, 45, 30)");
    expect(getCachedTint("sample-poster-url")).toBe("rgb(240, 45, 30)");
  });

  it("overwrites cached tint when updated", () => {
    setCachedTint("sample-poster-url", "rgb(10, 100, 200)");
    expect(getCachedTint("sample-poster-url")).toBe("rgb(10, 100, 200)");
    setCachedTint("sample-poster-url", "rgb(20, 150, 220)");
    expect(getCachedTint("sample-poster-url")).toBe("rgb(20, 150, 220)");
  });
});
