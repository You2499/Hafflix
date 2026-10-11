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

  const load = useCallback(async (): Promise<boolean> => {
    // Dedupe: attach to the in-flight request instead of firing a second.
    // Returns true optimistically — the owner reports the real outcome.
    if (inFlightRef.current) {
      await inFlightRef.current.catch(() => undefined);
      return true;
    }
    let libraryOk = false;
    const task = (async () => {
      try {
        // allSettled, not Promise.all: one slow/failing endpoint must never
        // discard the other's success and wedge the page on skeletons.
        // Timeouts live in apiFetch (AbortSignal.timeout per attempt).
        // cache:"no-cache" lets the browser revalidate via ETag: idle ticks
        // collapse to header-only 304s served transparently from cache.
        const [libraryResult, processingResult] = await Promise.allSettled([
          apiFetch<LibraryAsset[]>("/api/v3/library", { cache: "no-store" }, 2, 400, 15_000),
          apiFetch<ProcessingJobCard[]>("/api/v3/processing?include_completed=false", { cache: "no-store" }, 2, 400, 15_000),
        ]);
        const failures: unknown[] = [];
        if (libraryResult.status === "fulfilled") {
          setLibrary(libraryResult.value);
          libraryOk = true;
        } else {
          failures.push(libraryResult.reason);
        }
        if (processingResult.status === "fulfilled") {
          setProcessing(processingResult.value);
        } else {
          failures.push(processingResult.reason);
        }
        if (failures.length === 0) {
          setError(null);
          hasDataRef.current = true;
          backoffRef.current = 1000;
        } else if (libraryResult.status === "fulfilled") {
          // Library (the critical half) landed: paint it and keep stale
          // processing rows. A failed processing half must never blank
          // the catalog or wedge the page on skeletons.
          hasDataRef.current = true;
          backoffRef.current = 1000;
          setError(null);
        } else if (!hasDataRef.current) {
          const cause =
            libraryResult.status === "rejected" ? libraryResult.reason : failures[0];
          setError(cause instanceof Error ? cause.message : "Unable to connect");
        }
        // Transient poll failure with data on screen: keep stale UI.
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
    return libraryOk;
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
        const ok = await load().catch(() => false);
        schedule(!ok);
      }, delay);
    },
    [load],
  );

  const reload = useCallback(() => {
    setIsLoading(true);
    backoffRef.current = 1000;
    void load()
      .catch(() => false)
      .then((ok) => schedule(!ok));
  }, [load, schedule]);

  useEffect(() => {
    let disposed = false;
    void load()
      .catch(() => false)
      .then((ok) => {
        if (!disposed) schedule(!ok);
      });
    const onVisibility = () => {
      if (!document.hidden) {
        // Foreground return: one immediate refresh, then cadence.
        void load()
          .catch(() => false)
          .then((ok) => {
            if (!disposed) schedule(!ok);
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
