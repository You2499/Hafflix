"use client";

import { useCallback, useEffect, useState } from "react";
import { getViewerId } from "@/core/playback/watchState";
import { fetchWithTimeout } from "../lib/api-client";

export interface ContinueItem {
  asset_id: string;
  position_seconds: number;
  duration_seconds: number;
  completed: boolean;
  updated_at: string;
}

const REFRESH_MS = 30000;

/** Resumable titles for this browser. Single list request, idle cadence. */
export function useContinueWatching(enabled: boolean) {
  const [items, setItems] = useState<ContinueItem[]>([]);

  const load = useCallback(async () => {
    // Two attempts: a single dropped request on a cold tunnel must never
    // decide rail visibility. A definitive server answer (!ok) is final;
    // only network-level failures retry. Failures keep stale items — the
    // rail hides only on a truly-empty list, never on a failed fetch.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await fetchWithTimeout(
          "/api/v3/watch/continue/list",
          {
            headers: { "X-User-ID": getViewerId() },
            cache: "no-store",
          },
          8000,
        );
        if (!res.ok) return;
        setItems((await res.json()) as ContinueItem[]);
        return;
      } catch {
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    }
  }, []);

  const remove = useCallback(async (assetId: string) => {
    const previous = items;
    setItems((list) => list.filter((item) => item.asset_id !== assetId));
    try {
      const res = await fetchWithTimeout(
        `/api/v3/watch/${encodeURIComponent(assetId)}`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "X-User-ID": getViewerId(),
          },
          body: JSON.stringify({
            position_seconds: 0,
            duration_seconds: 1,
            completed: true,
          }),
        },
        8000,
      );
      // A definitive server rejection (409 not-READY, 404 deleted, 422)
      // must also revert: the row is untouched server-side.
      if (!res.ok) setItems(previous);
    } catch {
      setItems(previous);
    }
  }, [items]);

  useEffect(() => {
    // Never wipe on disable: gating (library still loading) must not blank
    // a healthy rail. Items clear only when the server returns an empty list.
    if (!enabled) return;
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, REFRESH_MS);
    const onVisible = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, load]);

  return { items, remove, reload: load };
}
