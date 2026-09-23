"use client";

import { useEffect, useState, useCallback } from "react";
import type { ProcessingJobCard } from "@/types/v3";
import { apiFetch } from "@/lib/api-client";

export interface SystemStatusData {
  status: "online" | "degraded" | "offline";
  service: string;
  hardwareEngine: string;
  videotoolboxReady: boolean;
  activeJobsCount: number;
  queuedJobsCount: number;
  storage: {
    freeFormatted: string;
    percentFree: number;
  };
  worker: {
    claimedBy: string | null;
    attemptCount: number;
  };
}

export function useGlobalTelemetry() {
  const [activeJob, setActiveJob] = useState<ProcessingJobCard | null>(null);
  const [allJobs, setAllJobs] = useState<ProcessingJobCard[]>([]);
  const [systemStatus, setSystemStatus] = useState<SystemStatusData>({
    status: "online",
    service: "cinema-v3",
    hardwareEngine: "Apple Silicon M2 VideoToolbox",
    videotoolboxReady: true,
    activeJobsCount: 0,
    queuedJobsCount: 0,
    storage: {
      freeFormatted: "APFS Media Volume",
      percentFree: 72,
    },
    worker: {
      claimedBy: null,
      attemptCount: 0,
    },
  });
  const [isServerHealthy, setIsServerHealthy] = useState<boolean>(true);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);

  const poll = useCallback(async () => {
    const startTime = performance.now();
    try {
      const [procJobs, healthRes] = await Promise.all([
        apiFetch<ProcessingJobCard[]>("/api/v3/processing?include_completed=false", {}, 1, 200).catch(() => null),
        fetch("/api/v3/healthz", { cache: "no-store" }).catch(() => null),
      ]);

      const roundTrip = Math.round(performance.now() - startTime);
      setLatencyMs(roundTrip);

      if (procJobs && Array.isArray(procJobs)) {
        setAllJobs(procJobs);
        const running = procJobs.find((j) => j.status === "RUNNING") || procJobs.find((j) => j.status === "QUEUED") || null;
        setActiveJob(running);
        setSystemStatus((prev) => ({
          ...prev,
          activeJobsCount: procJobs.filter((j) => j.status === "RUNNING").length,
          queuedJobsCount: procJobs.filter((j) => j.status === "QUEUED").length,
          worker: {
            ...prev.worker,
            claimedBy: running ? `Worker PID active` : null,
          },
        }));
      }

      if (healthRes && healthRes.ok) {
        setIsServerHealthy(true);
      } else if (!procJobs) {
        setIsServerHealthy(false);
      }
    } catch {
      setIsServerHealthy(false);
    }
  }, []);

  useEffect(() => {
    void poll();
    const interval = window.setInterval(() => void poll(), 3500);
    return () => window.clearInterval(interval);
  }, [poll]);

  return {
    activeJob,
    allJobs,
    systemStatus,
    isServerHealthy,
    latencyMs,
    refresh: poll,
  };
}
