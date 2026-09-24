"use client";

import { useEffect, useState } from "react";
import { fetchWithTimeout } from "@/lib/api-client";

export interface StageRecord {
  stage: string;
  status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | string;
  progress_percent: number;
}

const POLL_MS = 8000;

/** Per-stage states for one job. Same 8s cadence as the library poll. */
export function useJobStages(jobId: string | null, isOpen: boolean) {
  const [stages, setStages] = useState<StageRecord[] | null>(null);

  useEffect(() => {
    if (!isOpen || !jobId) {
      setStages(null);
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetchWithTimeout(
          `/api/v3/processing/${encodeURIComponent(jobId)}/stages`,
          { cache: "no-store" },
          8000,
        );
        if (!res.ok || cancelled) return;
        const rows = (await res.json()) as StageRecord[];
        if (!cancelled) setStages(rows);
      } catch {
        // Keep last known states; the header bar is the fallback.
      }
    };
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [jobId, isOpen]);

  return stages;
}
