import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { getViewerId } from "../watchState";

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, val: string) => store.set(key, String(val)),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
  };
}

describe("getViewerId", () => {
  const originalWindow = globalThis.window;
  let mockSessionStorage: ReturnType<typeof createMemoryStorage>;
  let mockLocalStorage: ReturnType<typeof createMemoryStorage>;

  beforeEach(() => {
    mockSessionStorage = createMemoryStorage();
    mockLocalStorage = createMemoryStorage();
    (globalThis as unknown as { window: unknown }).window = {
      sessionStorage: mockSessionStorage,
      localStorage: mockLocalStorage,
    };
  });

  afterEach(() => {
    (globalThis as unknown as { window: unknown }).window = originalWindow;
  });

  it("extracts authenticated userId from sessionStorage session", () => {
    mockSessionStorage.setItem(
      "hafflix:session",
      JSON.stringify({ userId: "user-gagan-123", username: "gagan" })
    );
    expect(getViewerId()).toBe("user-gagan-123");
  });

  it("falls back to localStorage session if sessionStorage is empty", () => {
    mockLocalStorage.setItem(
      "hafflix:session",
      JSON.stringify({ userId: "user-legacy-456", username: "legacy" })
    );
    expect(getViewerId()).toBe("user-legacy-456");
  });

  it("generates and stores an anonymous viewer ID when no session exists", () => {
    const id = getViewerId();
    expect(typeof id).toBe("string");
    expect(id.length).toBeGreaterThan(0);
    // Subsequent calls return the same cached viewer ID
    expect(getViewerId()).toBe(id);
  });
});
