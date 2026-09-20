"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api-client";
import type { LibraryAsset, ProcessingJobCard } from "@/types/v3";

const ACTIVE_INTERVAL_MS = 8000;
const IDLE_INTERVAL_MS = 30000;
const BACKOFF_CAP_MS = 30000;

interface LibraryData {
  library: LibraryAsset[];
  processing: ProcessingJobCard[];
  isLoading: boolean;
  error: string | null;
  reload: () => void;
}

/**
 * Single owner of library + processing polling.
 *
 * One combined request per tick (no per-card fetching), visible-tab only,
 * idle backoff when nothing is processing, exponential backoff on failure.
 * Replaces the previous dual-poller setup that fired competing intervals.
 */
export function useLibraryData(): LibraryData {
  const [library, setLibrary] = useState<LibraryAsset[]>([]);
  const [processing, setProcessing] = useState<ProcessingJobCard[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const hasDataRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const backoffRef = useRef(1000);
  const stateRef = useRef({ library, processing });
  stateRef.current = { library, processing };

  const load = useCallback(async () => {
    // Dedupe: attach to the in-flight request instead of firing a second.
    if (inFlightRef.current) {
      await inFlightRef.current.catch(() => undefined);
      return;
    }
    const task = (async () => {
      try {
        const [nextLibrary, nextProcessing] = await Promise.all([
          apiFetch<LibraryAsset[]>("/api/v3/library", {}, 1, 200),
          apiFetch<ProcessingJobCard[]>("/api/v3/processing?include_completed=false", {}, 1, 200),
        ]);
        setLibrary(nextLibrary);
        setProcessing(nextProcessing);
        setError(null);
        hasDataRef.current = nextLibrary.length > 0 || nextProcessing.length > 0;
        backoffRef.current = 1000;
      } catch (cause: unknown) {
        if (!hasDataRef.current) {
          setError(cause instanceof Error ? cause.message : "Unable to connect");
        }
        // Transient poll failure with data on screen: keep stale UI.
      } finally {
        setIsLoading(false);
      }
    })();
    inFlightRef.current = task;
    try {
      await task;
    } finally {
      inFlightRef.current = null;
    }
  }, []);

  const schedule = useCallback(
    (failed: boolean) => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      const hasJobs = stateRef.current.processing.some(
        (job) => job.status === "RUNNING" || job.status === "QUEUED",
      );
      const delay = failed
        ? Math.min(backoffRef.current, BACKOFF_CAP_MS)
        : hasJobs
          ? ACTIVE_INTERVAL_MS
          : IDLE_INTERVAL_MS;
      if (failed) backoffRef.current = Math.min(backoffRef.current * 2, BACKOFF_CAP_MS);
      timerRef.current = window.setTimeout(async () => {
        if (document.hidden) {
          schedule(false);
          return;
        }
        await load().catch(() => undefined);
        schedule(false);
      }, delay);
    },
    [load],
  );

  const reload = useCallback(() => {
    setIsLoading(true);
    backoffRef.current = 1000;
    void load()
      .catch(() => undefined)
      .finally(() => schedule(false));
  }, [load, schedule]);

  useEffect(() => {
    let disposed = false;
    void load()
      .catch(() => undefined)
      .finally(() => {
        if (!disposed) schedule(false);
      });
    const onVisibility = () => {
      if (!document.hidden) {
        // Foreground return: one immediate refresh, then cadence.
        void load()
          .catch(() => undefined)
          .finally(() => {
            if (!disposed) schedule(false);
          });
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, [load, schedule]);

  return { library, processing, isLoading, error, reload };
}
