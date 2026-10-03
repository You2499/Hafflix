"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { TelemetryMetrics } from "@/types/v3";

export type LogLevel = "INFO" | "WARN" | "ERROR" | "SUCCESS" | "DEBUG";

export interface LogEntry {
  id: number;
  job_id: string;
  stage: string;
  level: LogLevel | string;
  message: string;
  timestamp: string;
  payload?: TelemetryMetrics | null;
}

interface UseJobLogsOptions {
  jobId: string | null;
  isPaused: boolean;
  onMetricsUpdate?: (metrics: TelemetryMetrics, stage: string) => void;
}

const MAX_LOGS_CAPACITY = 20000;
const BATCH_FLUSH_INTERVAL_MS = 100;

export function useJobLogs({
  jobId,
  isPaused,
  onMetricsUpdate,
}: UseJobLogsOptions) {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [isConnected, setIsConnected] = useState(false);

  // References for queueing and micro-batching
  const pendingBufferRef = useRef<LogEntry[]>([]);
  const pausedQueueRef = useRef<LogEntry[]>([]);
  const isPausedRef = useRef(isPaused);
  isPausedRef.current = isPaused;

  const flushTimerRef = useRef<number | null>(null);
  const seenIdsRef = useRef<Set<number>>(new Set());
  const eventSourceRef = useRef<EventSource | null>(null);

  // Callback ref to avoid tearing in SSE handler
  const onMetricsUpdateRef = useRef(onMetricsUpdate);
  onMetricsUpdateRef.current = onMetricsUpdate;

  // Schedule batched flush to React state
  const scheduleFlush = useCallback(() => {
    if (flushTimerRef.current !== null) return;

    flushTimerRef.current = window.setTimeout(() => {
      flushTimerRef.current = null;
      if (pendingBufferRef.current.length === 0) return;

      const newBatch = pendingBufferRef.current;
      pendingBufferRef.current = [];

      setLogs((prev) => {
        const combined = prev.concat(newBatch);
        if (combined.length > MAX_LOGS_CAPACITY) {
          return combined.slice(-MAX_LOGS_CAPACITY);
        }
        return combined;
      });
    }, BATCH_FLUSH_INTERVAL_MS);
  }, []);

  // Handle stream pause toggle flush
  useEffect(() => {
    if (!isPaused && pausedQueueRef.current.length > 0) {
      const queued = pausedQueueRef.current;
      pausedQueueRef.current = [];
      pendingBufferRef.current.push(...queued);
      scheduleFlush();
    }
  }, [isPaused, scheduleFlush]);

  // Main SSE and initial tail connection
  useEffect(() => {
    if (!jobId) {
      setLogs([]);
      setIsConnected(false);
      seenIdsRef.current.clear();
      return;
    }

    let isMounted = true;

    // Cleanup previous EventSource
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }

    pendingBufferRef.current = [];
    pausedQueueRef.current = [];
    seenIdsRef.current.clear();

    // 1. Fetch initial tail (wide enough to include stage completions from
    // hours ago — the ladder monitor derives done-state from history).
    fetch(`/api/v3/processing/${jobId}/logs?limit=20000`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : []))
      .then((initialLogs: LogEntry[]) => {
        if (!isMounted) return;
        const deduped: LogEntry[] = [];
        for (const item of initialLogs) {
          if (!seenIdsRef.current.has(item.id)) {
            seenIdsRef.current.add(item.id);
            deduped.push(item);
          }
        }
        setLogs(deduped);

        // Notify metrics of latest payload
        for (let i = initialLogs.length - 1; i >= 0; i--) {
          const p = initialLogs[i].payload;
          if (p && Object.keys(p).length > 0 && onMetricsUpdateRef.current) {
            onMetricsUpdateRef.current(p, initialLogs[i].stage);
            break;
          }
        }
      })
      .catch(() => {});

    // 2. Open live SSE stream
    const es = new EventSource(`/api/v3/processing/${jobId}/logs/stream`);
    eventSourceRef.current = es;

    es.onopen = () => {
      if (isMounted) setIsConnected(true);
    };

    es.onmessage = (event) => {
      try {
        const entry = JSON.parse(event.data) as LogEntry;

        // Extract and forward live granular telemetry immediately
        if (entry.payload && Object.keys(entry.payload).length > 0) {
          if (onMetricsUpdateRef.current) {
            onMetricsUpdateRef.current(entry.payload, entry.stage);
          }
        }

        // Fast O(1) deduplication check
        if (entry.id && seenIdsRef.current.has(entry.id)) {
          return;
        }
        if (entry.id) {
          seenIdsRef.current.add(entry.id);
          // Keep set from growing unbounded
          if (seenIdsRef.current.size > MAX_LOGS_CAPACITY * 2) {
            const arr = Array.from(seenIdsRef.current);
            seenIdsRef.current = new Set(arr.slice(-MAX_LOGS_CAPACITY));
          }
        }

        if (isPausedRef.current) {
          pausedQueueRef.current.push(entry);
        } else {
          pendingBufferRef.current.push(entry);
          scheduleFlush();
        }
      } catch {
        // Ignore unparseable frames or SSE comments
      }
    };

    es.onerror = () => {
      if (isMounted) setIsConnected(false);
    };

    return () => {
      isMounted = false;
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      es.close();
      eventSourceRef.current = null;
    };
  }, [jobId, scheduleFlush]);

  const clearLogs = useCallback(() => {
    setLogs([]);
    pendingBufferRef.current = [];
    pausedQueueRef.current = [];
    seenIdsRef.current.clear();
  }, []);

  return {
    logs,
    clearLogs,
    isConnected,
  };
}
