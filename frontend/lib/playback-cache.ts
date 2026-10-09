import type { PlaybackSource } from "@/types/v3";
import { DEFAULT_API_TIMEOUT_MS, fetchWithTimeout } from "./api-client";

interface CacheEntry {
  promise: Promise<PlaybackSource>;
  cachedAt: number;
}

const playbackCache = new Map<string, CacheEntry>();
// Bounded LRU: hover-every-title sessions must not pin metadata forever.
const MAX_CACHED_SOURCES = 12;
// 15-minute TTL: enough for hover/click prewarm without pinning stale tickets for hours
const CACHE_TTL_MS = 15 * 60 * 1000;

/**
 * Speculatively pre-warm playback metadata (<50ms click-to-play).
 *
 * The ticket is optional: callers with a live Hafflix session pass the
 * Convex-minted playback ticket (sent as Bearer); callers without one
 * (hover prewarm with no session handy) skip silently instead of spraying
 * guaranteed-401 requests. The watch page always mints its own ticket, so
 * skipping here only costs one metadata round-trip on first play.
 */
export function preloadPlaybackSource(
  assetId: string,
  playbackTicket?: string,
): Promise<PlaybackSource> | undefined {
  const existing = playbackCache.get(assetId);
  const now = Date.now();
  if (existing && now - existing.cachedAt < CACHE_TTL_MS) {
    return existing.promise;
  }
  if (!playbackTicket) return undefined;

  const promise = fetchWithTimeout(
    `/api/v3/playback/${assetId}`,
    {
      cache: "default",
      credentials: "include",
      headers: { Authorization: `Bearer ${playbackTicket}` },
    },
    DEFAULT_API_TIMEOUT_MS,
  )
    .then((res) => {
      if (!res.ok) throw new Error(`Playback metadata load failed (${res.status})`);
      return res.json() as Promise<PlaybackSource>;
    })
    .catch((err) => {
      playbackCache.delete(assetId); // Clear on failure to allow clean retry
      throw err;
    });

  playbackCache.set(assetId, { promise, cachedAt: now });
  while (playbackCache.size > MAX_CACHED_SOURCES) {
    const oldest = playbackCache.keys().next();
    if (oldest.done) break;
    playbackCache.delete(oldest.value);
  }
  return promise;
}

/**
 * Returns pre-warmed playback metadata if available and unexpired, avoiding network waterfall.
 */
export function getCachedPlaybackSource(assetId: string): Promise<PlaybackSource> | undefined {
  const existing = playbackCache.get(assetId);
  if (!existing) return undefined;
  if (Date.now() - existing.cachedAt >= CACHE_TTL_MS) {
    playbackCache.delete(assetId);
    return undefined;
  }
  return existing.promise;
}
