"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useAuth } from "@/components/auth/AuthProvider";
import type { JobStageRecord, LibraryAsset, ProcessingJobCard, TelemetryMetrics } from "@/types/v3";
import { apiFetch } from "@/lib/api-client";

export type LogLevel = "INFO" | "WARN" | "ERROR" | "SUCCESS";

export interface LogEntry {
  id: number;
  job_id: string;
  stage: string;
  level: LogLevel | string;
  message: string;
  timestamp: string;
  payload?: TelemetryMetrics | null;
}

export interface LocalFileCandidate {
  filename: string;
  relative_path: string;
  size_bytes: number;
  size_formatted: string;
  modified_epoch: number;
  modified_iso: string;
  clean_title: string;
  detected_year?: number | null;
  companion_subtitle: string | null;
  companion_poster?: string | null;
  all_subtitles_found: string[];
  already_ingested: boolean;
  ingested_asset_id: string | null;
  media_info: {
    duration_seconds?: number;
    width?: number;
    height?: number;
    fps?: number;
    video_codec?: string;
    hdr?: boolean;
    dolby_vision?: boolean;
    audio_tracks?: Array<{ codec: string; channels: number; channel_layout?: string; language?: string }>;
    embedded_subtitles?: Array<{ codec: string; language?: string; title?: string }>;
  } | null;
}

export function useAdminOperations() {
  const [library, setLibrary] = useState<LibraryAsset[]>([]);
  const [jobs, setJobs] = useState<ProcessingJobCard[]>([]);
  const [localFiles, setLocalFiles] = useState<LocalFileCandidate[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [metrics, setMetrics] = useState<TelemetryMetrics | null>(null);

  const [stages, setStages] = useState<JobStageRecord[]>([]);
  const [isStreamPaused, setIsStreamPaused] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadSpeed, setUploadSpeed] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  // Realtime pin mirror: the homepage subscribes to this row and reacts
  // instantly instead of waiting on the library poll.
  const setPinRow = useMutation(api.spotlight.setPin);
  const { token } = useAuth();

  const pausedQueueRef = useRef<LogEntry[]>([]);
  const eventSourceRef = useRef<EventSource | null>(null);

  const isStreamPausedRef = useRef(isStreamPaused);
  useEffect(() => {
    isStreamPausedRef.current = isStreamPaused;
  }, [isStreamPaused]);

  // 1. Fetch library & processing lists
  const refreshData = useCallback(async () => {
    try {
      const [nextLib, jobList] = await Promise.all([
        apiFetch<LibraryAsset[]>("/api/v3/library", {}, 2, 200).catch(() => null),
        apiFetch<ProcessingJobCard[]>("/api/v3/processing", {}, 2, 200).catch(() => null),
      ]);
      if (nextLib) {
        setLibrary((prev) => {
          if (
            prev.length === nextLib.length &&
            prev.every((item, i) => item.id === nextLib[i].id && item.masterManifestUrl === nextLib[i].masterManifestUrl && item.isSpotlight === nextLib[i].isSpotlight)
          ) {
            return prev;
          }
          return nextLib;
        });
      }
      if (jobList) {
        setJobs((prev) => {
          if (
            prev.length === jobList.length &&
            prev.every(
              (item, i) =>
                item.id === jobList[i].id &&
                item.status === jobList[i].status &&
                item.progressPercent === jobList[i].progressPercent &&
                item.currentStage === jobList[i].currentStage &&
                item.etaSeconds === jobList[i].etaSeconds
            )
          ) {
            return prev;
          }
          return jobList;
        });
        // Automatically select the first running or queued job if none selected
        setSelectedJobId((current) => {
          if (current && jobList.some((j) => j.id === current)) return current;
          const active = jobList.find((j) => j.status === "RUNNING" || j.status === "QUEUED");
          return active ? active.id : jobList[0]?.id ?? null;
        });
      }
    } catch {
      // transient network retry
    }
  }, []);

  const refreshLocalFiles = useCallback(async () => {
    try {
      const candidates = await apiFetch<LocalFileCandidate[]>("/api/v3/ingest/local-files", {}, 1, 200).catch(() => null);
      if (candidates) {
        setLocalFiles((prev) => {
          if (
            prev.length === candidates.length &&
            prev.every((item, i) => item.filename === candidates[i].filename && item.size_bytes === candidates[i].size_bytes)
          ) {
            return prev;
          }
          return candidates;
        });
      }
    } catch {
      // retry next poll
    }
  }, []);

  const refreshStages = useCallback(async (jobId: string) => {
    try {
      const stageRecords = await apiFetch<JobStageRecord[]>(`/api/v3/processing/${jobId}/stages`, {}, 1, 200).catch(() => null);
      if (stageRecords) {
        setStages((prev) => {
          if (
            prev.length === stageRecords.length &&
            prev.every(
              (item, i) =>
                item.id === stageRecords[i].id &&
                item.status === stageRecords[i].status &&
                item.progress_percent === stageRecords[i].progress_percent
            )
          ) {
            return prev;
          }
          return stageRecords;
        });
      }
    } catch {
      // retry next poll
    }
  }, []);

  useEffect(() => {
    void Promise.all([refreshData(), refreshLocalFiles()]).finally(() => setIsLoading(false));
    const interval = window.setInterval(() => {
      void refreshData();
    }, 2500);
    return () => window.clearInterval(interval);
  }, [refreshData, refreshLocalFiles]);

  useEffect(() => {
    if (!selectedJobId) {
      setStages([]);
      return;
    }
    void refreshStages(selectedJobId);
    const interval = window.setInterval(() => {
      void refreshStages(selectedJobId);
    }, 2500);
    return () => window.clearInterval(interval);
  }, [selectedJobId, refreshStages]);

  // 2. Real-time SSE Log Streaming for selected job
  useEffect(() => {
    if (!selectedJobId) {
      setLogs([]);
      setMetrics(null);
      return;
    }

    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }

    // Fetch initial tail
    fetch(`/api/v3/processing/${selectedJobId}/logs?limit=300`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : []))
      .then((initialLogs: LogEntry[]) => {
        setLogs(initialLogs);
        // Extract latest metrics if present
        for (let i = initialLogs.length - 1; i >= 0; i--) {
          const p = initialLogs[i].payload;
          if (p && Object.keys(p).length > 0) {
            setMetrics(p);
            break;
          }
        }
      })
      .catch(() => {});

    // Open live SSE stream
    const es = new EventSource(`/api/v3/processing/${selectedJobId}/logs/stream`);
    eventSourceRef.current = es;

    es.onmessage = (event) => {
      try {
        const entry = JSON.parse(event.data) as LogEntry;
        if (entry.payload && Object.keys(entry.payload).length > 0) {
          setMetrics((prev) => {
            // Stage partition: reset transient metrics ONLY if the pipeline stage actually transitioned
            const isStageChange = Boolean(
              prev?.stage && entry.stage && prev.stage !== entry.stage
            );
            const base = isStageChange ? {} : (prev || {});
            return {
              ...base,
              ...entry.payload,
              stage: entry.stage,
            };
          });
        }

        if (isStreamPausedRef.current) {
          if (!pausedQueueRef.current.some((item) => item.id === entry.id)) {
            pausedQueueRef.current.push(entry);
          }
        } else {
          setLogs((prev) => {
            if (prev.some((item) => item.id === entry.id)) {
              return prev;
            }
            const next = [...prev, entry];
            return next.length > 20000 ? next.slice(-20000) : next;
          });
        }
      } catch {
        // parse error ignored
      }
    };

    es.onerror = () => {
      // Reconnect handled automatically by EventSource
    };

    return () => {
      es.close();
      eventSourceRef.current = null;
    };
  }, [selectedJobId]);

  const togglePauseStream = useCallback(() => {
    setIsStreamPaused((paused) => {
      if (paused) {
        // Flush queue
        const queued = pausedQueueRef.current;
        pausedQueueRef.current = [];
        setLogs((prev) => [...prev, ...queued].slice(-20000));
      }
      return !paused;
    });
  }, []);

  const clearLogs = useCallback(() => {
    setLogs([]);
    pausedQueueRef.current = [];
  }, []);

  // 3. Actions
  const ingestLocalFile = useCallback(
    async (
      title: string,
      videoFilename: string,
      subtitleFilename?: string | null,
      posterFile?: File | null,
      posterFilename?: string | null
    ) => {
      setStatusMessage("Staging local movie…");
      try {
        const res = await fetch("/api/v3/ingest/local", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title,
            video_filename: videoFilename,
            subtitle_filename: subtitleFilename || null,
            poster_filename: posterFilename || null,
          }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({ detail: "Ingest failed" }));
          setStatusMessage(`Error: ${err.detail || "Ingest failed"}`);
          return null;
        }
        const data = (await res.json()) as { asset_id: string; job_id: string };

        // If a manual poster image file was uploaded, attach it immediately
        if (posterFile) {
          try {
            const formData = new FormData();
            formData.append("file", posterFile);
            await fetch(`/api/v3/assets/${data.asset_id}/poster`, {
              method: "POST",
              body: formData,
            });
          } catch {
            // Non-blocking poster upload failure
          }
        }

        setStatusMessage(`Job ${data.job_id} queued! Hardware pipeline initiated.`);
        setSelectedJobId(data.job_id);
        await refreshData();
        await refreshLocalFiles();
        return data;
      } catch (e: unknown) {
        setStatusMessage(`Network error: ${e instanceof Error ? e.message : String(e)}`);
        return null;
      }
    },
    [refreshData, refreshLocalFiles]
  );

  const uploadBrowserFile = useCallback(
    async (
      title: string,
      videoFile: File,
      subtitleFile?: File | null,
      posterFile?: File | null
    ) => {
      setIsUploading(true);
      setUploadProgress(0);
      setUploadSpeed("0 MB/s");
      setStatusMessage("Uploading source file to Cinema server…");

      return new Promise<{ asset_id: string; job_id: string } | null>((resolve) => {
        const form = new FormData();
        form.set("title", title);
        form.set("video", videoFile);
        if (subtitleFile) form.set("subtitle", subtitleFile);
        if (posterFile) form.set("poster", posterFile);

        const xhr = new XMLHttpRequest();
        const startTime = Date.now();

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) {
            const percent = Math.round((event.loaded / event.total) * 100);
            setUploadProgress(percent);
            const elapsedSec = (Date.now() - startTime) / 1000;
            if (elapsedSec > 0.5) {
              const mbSec = event.loaded / (1024 * 1024) / elapsedSec;
              setUploadSpeed(`${mbSec.toFixed(1)} MB/s`);
            }
          }
        };

        xhr.onload = () => {
          setIsUploading(false);
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              const data = JSON.parse(xhr.responseText) as { asset_id: string; job_id: string };
              setStatusMessage(`Upload complete! Job ${data.job_id} queued.`);
              setSelectedJobId(data.job_id);
              void refreshData();
              resolve(data);
            } catch {
              setStatusMessage("Upload finished but response parse error.");
              resolve(null);
            }
          } else {
            setStatusMessage(`Upload failed (HTTP ${xhr.status}): ${xhr.responseText.slice(0, 100)}`);
            resolve(null);
          }
        };

        xhr.onerror = () => {
          setIsUploading(false);
          setStatusMessage("Network error during file upload.");
          resolve(null);
        };

        // Upload directly to port 8000 if reachable to bypass Next.js 10MB proxy limit
        const uploadUrl =
          typeof window !== "undefined" && window.location.hostname === "localhost"
            ? "http://localhost:8000/api/v3/ingest/upload"
            : "/api/v3/ingest/upload";

        xhr.open("POST", uploadUrl);
        xhr.send(form);
      });
    },
    [refreshData]
  );

  const cancelJob = useCallback(
    async (jobId: string) => {
      try {
        const res = await fetch(`/api/v3/processing/${jobId}/cancel`, { method: "POST" });
        if (res.ok) {
          setStatusMessage(`Cancellation requested for job ${jobId}.`);
          await refreshData();
        }
      } catch {
        setStatusMessage("Failed to request job cancellation.");
      }
    },
    [refreshData]
  );

  const retryJob = useCallback(
    async (jobId: string) => {
      try {
        const res = await fetch(`/api/v3/processing/${jobId}/retry`, { method: "POST" });
        if (res.ok) {
          setStatusMessage(`Job ${jobId} queued for retry from last checkpoint.`);
          setSelectedJobId(jobId);
          await refreshData();
          await refreshStages(jobId);
        }
      } catch {
        setStatusMessage("Failed to retry job.");
      }
    },
    [refreshData, refreshStages]
  );

  const resumeJob = useCallback(
    async (jobId: string, fromStage?: string) => {
      try {
        const query = fromStage ? `?from_stage=${encodeURIComponent(fromStage)}` : "";
        const res = await fetch(`/api/v3/processing/${jobId}/resume${query}`, { method: "POST" });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          const stageName = data?.resumed_from_stage || "detected checkpoint";
          setStatusMessage(`Pipeline resumed automatically from stage ${stageName}.`);
          setSelectedJobId(jobId);
          await refreshData();
          await refreshStages(jobId);
        } else {
          const err = await res.json().catch(() => ({ detail: "Failed to resume job" }));
          setStatusMessage(`Resume failed: ${err.detail || "Server error"}`);
        }
      } catch {
        setStatusMessage("Failed to resume job due to network error.");
      }
    },
    [refreshData, refreshStages]
  );

  const deleteMovie = useCallback(
    async (assetId: string, title: string) => {
      try {
        const res = await fetch(`/api/v3/assets/${assetId}`, { method: "DELETE" });
        if (res.ok) {
          setStatusMessage(`Permanently deleted "${title}".`);
          await refreshData();
          await refreshLocalFiles();
        } else {
          setStatusMessage(`Failed to delete "${title}".`);
        }
      } catch {
        setStatusMessage("Error communicating with delete endpoint.");
      }
    },
    [refreshData, refreshLocalFiles]
  );

  const clearCompletedJobs = useCallback(async () => {
    try {
      const res = await fetch("/api/v3/processing/completed", { method: "DELETE" });
      if (res.ok) {
        await refreshData();
      }
    } catch {
      // ignore
    }
  }, [refreshData]);

  const setSpotlight = useCallback(
    async (assetId: string | null) => {
      // Optimistic update
      setLibrary((prev) =>
        prev.map((item) => ({
          ...item,
          isSpotlight: item.id === assetId,
        }))
      );
      try {
        await apiFetch("/api/v3/library/spotlight", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ asset_id: assetId }),
        });
        // Backend first, Convex second — homepage viewers see it realtime.
        // Pinning is admin-only server-side; without a token this throws
        // and the optimistic update below is reverted via refreshData.
        if (!token) throw new Error("Session expired. Please sign in again.");
        setPinRow({ assetId: assetId ?? undefined, authToken: token }).catch(() => undefined);
        setStatusMessage(
          assetId
            ? "Updated homepage billboard spotlight."
            : "Reverted homepage spotlight to auto-curation."
        );
      } catch {
        await refreshData();
        setStatusMessage("Failed to update spotlight. Reverted to previous state.");
      }
    },
    [refreshData, setPinRow, token]
  );

  const activeJob = useMemo(
    () => jobs.find((j) => j.id === selectedJobId) || jobs[0] || null,
    [jobs, selectedJobId]
  );

  return useMemo(
    () => ({
      library,
      jobs,
      localFiles,
      selectedJobId,
      setSelectedJobId,
      activeJob,
      stages,
      logs,
      metrics,
      isStreamPaused,
      togglePauseStream,
      clearLogs,
      isUploading,
      uploadProgress,
      uploadSpeed,
      statusMessage,
      setStatusMessage,
      isLoading,
      refreshData,
      refreshLocalFiles,
      refreshStages,
      ingestLocalFile,
      uploadBrowserFile,
      cancelJob,
      retryJob,
      resumeJob,
      deleteMovie,
      clearCompletedJobs,
      setSpotlight,
    }),
    [
      library,
      jobs,
      localFiles,
      selectedJobId,
      activeJob,
      stages,
      logs,
      metrics,
      isStreamPaused,
      togglePauseStream,
      clearLogs,
      isLoading,
      isUploading,
      uploadProgress,
      uploadSpeed,
      statusMessage,
      refreshData,
      refreshLocalFiles,
      refreshStages,
      ingestLocalFile,
      uploadBrowserFile,
      cancelJob,
      retryJob,
      resumeJob,
      deleteMovie,
      clearCompletedJobs,
      setSpotlight,
    ]
  );
}
