"use client";

import { useCallback, useEffect, useState } from "react";

const WATCHLIST_KEY = "hafflix_watchlist";

export function useWatchlist() {
  const [ids, setIds] = useState<string[]>([]);

  useEffect(() => {
    try {
      const stored = sessionStorage.getItem(WATCHLIST_KEY) || localStorage.getItem(WATCHLIST_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) setIds(parsed.filter((v): v is string => typeof v === "string"));
      }
    } catch {
      // ignore corrupt storage
    }
  }, []);

  const toggle = useCallback((assetId: string) => {
    setIds((prev) => {
      const next = prev.includes(assetId) ? prev.filter((id) => id !== assetId) : [...prev, assetId];
      try {
        sessionStorage.setItem(WATCHLIST_KEY, JSON.stringify(next));
      } catch {
        // ignore quota errors
      }
      return next;
    });
  }, []);

  return { ids, toggle, count: ids.length };
}
