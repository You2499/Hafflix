/**
 * Session-scoped Spotlight anchor & player exit coordination.
 * 
 * Rules:
 * 1. Synchronously reads and writes active spotlight heroes per (viewerId, tab)
 *    to sessionStorage. This GUARANTEES that page refreshes (Cmd+R / F5) NEVER
 *    mutate or rotate the spotlight hero.
 * 2. Records player exit events (both "Back to browse" and outro exit "Back to Home")
 *    so the main page can retire the title just viewed and elect a fresh recommendation.
 */

const SPOTLIGHT_SESSION_PREFIX = "hafflix_spotlight_";
const PLAYER_EXIT_KEY = "hafflix_player_exit";

function getStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      return window.sessionStorage;
    }
    if (typeof globalThis !== "undefined" && (globalThis as unknown as { sessionStorage?: Storage }).sessionStorage) {
      return (globalThis as unknown as { sessionStorage: Storage }).sessionStorage;
    }
  } catch {
    // ignore
  }
  return null;
}

export function getActiveSessionHero(viewerId: string, tab: string): string | null {
  if (!viewerId) return null;
  const storage = getStorage();
  if (!storage) return null;
  try {
    const val = storage.getItem(`${SPOTLIGHT_SESSION_PREFIX}${viewerId}_${tab}`);
    return val && val.trim().length > 0 ? val : null;
  } catch {
    return null;
  }
}

export function setActiveSessionHero(viewerId: string, tab: string, assetId: string): void {
  if (!viewerId || !assetId) return;
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(`${SPOTLIGHT_SESSION_PREFIX}${viewerId}_${tab}`, assetId);
  } catch {
    // sessionStorage quota or security restrictions
  }
}

export function clearActiveSessionHero(viewerId: string, tab: string): void {
  if (!viewerId) return;
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(`${SPOTLIGHT_SESSION_PREFIX}${viewerId}_${tab}`);
  } catch {
    // ignore
  }
}

export function recordPlayerExit(assetId: string): void {
  if (!assetId) return;
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(
      PLAYER_EXIT_KEY,
      JSON.stringify({ assetId, exitedAt: Date.now() })
    );
  } catch {
    // ignore
  }
}

export function consumePlayerExit(): string | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(PLAYER_EXIT_KEY);
    if (!raw) return null;
    storage.removeItem(PLAYER_EXIT_KEY);
    const parsed = JSON.parse(raw) as { assetId?: string; exitedAt?: number };
    // Only honor player exits that occurred within the last 15 minutes
    if (parsed.assetId && typeof parsed.exitedAt === "number" && Date.now() - parsed.exitedAt < 900_000) {
      return parsed.assetId;
    }
    return null;
  } catch {
    return null;
  }
}
