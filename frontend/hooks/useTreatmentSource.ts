"use client";

import { useEffect, useState } from "react";

/**
 * On-demand versioned title-treatment source URLs (?v=mtime), keyed by asset.
 *
 * Backend library payloads are READY-only, so processing titles only ever
 * get unversioned inline `/media/{id}/title-treatment-source.*` URLs — and
 * those stick in Next's server-side optimizer cache for up to an hour after
 * an admin swaps the source (no client hard-refresh can bust it). Fetching
 * the treatment `current` record returns the versioned URL, which is a new
 * optimizer cache key the moment the file changes.
 */
async function fetchSourceUrl(assetId: string): Promise<string | null> {
  try {
    const res = await fetch(`/api/v3/assets/${assetId}/title-treatment`, {
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { source_url?: unknown };
    return typeof data.source_url === "string" && data.source_url.length > 0
      ? data.source_url
      : null;
  } catch {
    return null;
  }
}

/** Single-asset version: fresh source URL or null. */
export function useTreatmentSourceUrl(assetId: string | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!assetId) {
      setUrl(null);
      return;
    }
    let cancelled = false;
    setUrl(null);
    void fetchSourceUrl(assetId).then((fresh) => {
      if (!cancelled) setUrl(fresh);
    });
    return () => {
      cancelled = true;
    };
  }, [assetId]);
  return url;
}

/** Multi-asset version for lists: one bounded fetch per distinct id. */
export function useTreatmentSourceMap(assetIds: readonly string[]): Record<string, string> {
  const [map, setMap] = useState<Record<string, string>>({});
  const key = [...new Set(assetIds.filter(Boolean))].sort().join(",");
  useEffect(() => {
    if (!key) {
      setMap({});
      return;
    }
    let cancelled = false;
    void Promise.all(
      key.split(",").map(async (id) => [id, await fetchSourceUrl(id)] as const),
    ).then((pairs) => {
      if (cancelled) return;
      const next: Record<string, string> = {};
      for (const [id, url] of pairs) {
        if (url) next[id] = url;
      }
      setMap(next);
    });
    return () => {
      cancelled = true;
    };
  }, [key]);
  return map;
}
