import type { PlaybackSource } from "@/types/v3";
import { DEFAULT_API_TIMEOUT_MS, fetchWithTimeout } from "./api-client";

const playbackCache = new Map<string, Promise<PlaybackSource>>();
// Bounded LRU: hover-every-title sessions must not pin metadata forever.
const MAX_CACHED_SOURCES = 12;

/**
 * Speculatively pre-warm playback metadata on hover or touchstart (<50ms click-to-play).
 */
export function preloadPlaybackSource(assetId: string, playbackTicket: string): Promise<PlaybackSource> {
  const existing = playbackCache.get(assetId);
  if (existing) return existing;

  const promise = fetchWithTimeout(
    `/api/v3/playback/${assetId}`,
    { cache: "default", headers: { Authorization: `Bearer ${playbackTicket}` } },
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

  playbackCache.set(assetId, promise);
  while (playbackCache.size > MAX_CACHED_SOURCES) {
    const oldest = playbackCache.keys().next();
    if (oldest.done) break;
    playbackCache.delete(oldest.value);
  }
  return promise;
}

/**
 * Returns pre-warmed playback metadata if available, avoiding network waterfall.
 */
export function getCachedPlaybackSource(assetId: string): Promise<PlaybackSource> | undefined {
  return playbackCache.get(assetId);
}
