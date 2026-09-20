import type { PlaybackSource } from "@/types/v3";

const playbackCache = new Map<string, Promise<PlaybackSource>>();

/**
 * Speculatively pre-warm playback metadata on hover or touchstart (<50ms click-to-play).
 */
export function preloadPlaybackSource(assetId: string): Promise<PlaybackSource> {
  const existing = playbackCache.get(assetId);
  if (existing) return existing;

  const promise = fetch(`/api/v3/playback/${assetId}`, { cache: "default" })
    .then((res) => {
      if (!res.ok) throw new Error(`Playback metadata load failed (${res.status})`);
      return res.json() as Promise<PlaybackSource>;
    })
    .catch((err) => {
      playbackCache.delete(assetId); // Clear on failure to allow clean retry
      throw err;
    });

  playbackCache.set(assetId, promise);
  return promise;
}

/**
 * Returns pre-warmed playback metadata if available, avoiding network waterfall.
 */
export function getCachedPlaybackSource(assetId: string): Promise<PlaybackSource> | undefined {
  return playbackCache.get(assetId);
}
