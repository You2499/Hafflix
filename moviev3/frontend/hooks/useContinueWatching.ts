"use client";

import { useCallback, useEffect, useState } from "react";
import { getViewerId } from "@/core/playback/watchState";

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
    try {
      const res = await fetch("/api/v3/watch/continue/list", {
        headers: { "X-User-ID": getViewerId() },
        cache: "no-store",
      });
      if (!res.ok) return;
      setItems((await res.json()) as ContinueItem[]);
    } catch {
      // Ignore — rail simply hides.
    }
  }, []);

  const remove = useCallback(async (assetId: string) => {
    const previous = items;
    setItems((list) => list.filter((item) => item.asset_id !== assetId));
    try {
      await fetch(`/api/v3/watch/${encodeURIComponent(assetId)}`, {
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
      });
    } catch {
      setItems(previous);
    }
  }, [items]);

  useEffect(() => {
    if (!enabled) {
      setItems([]);
      return;
    }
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
