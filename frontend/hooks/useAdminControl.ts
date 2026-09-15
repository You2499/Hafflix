import { useCallback, useEffect, useRef, useState } from "react";
import { LogEntry, ModelDownloadTelemetry, ModelInfo, PipelineStatus, StorageBreakdown, UploadedFile } from "@/types/admin";
import { broadcastMediaUpdated } from "@/lib/media-sync";

function sanitizeStatus(data: any): PipelineStatus {
  if (!data || typeof data !== "object") {
    return {
      state: "IDLE",
      stage: "None",
      progress: 0,
      overall_pct: 0,
      speed: "1.0x",
      runtime_seconds: 0,
      pid: null,
      current_file: null,
      fps: 0,
      sub_step: null,
      sub_step_id: null,
      sub_step_name: null,
      rendition: null,
      rendition_pct: 0,
      eta_str: null,
      stage_eta_str: null,
      eta_s: 0,
      active_segment: null,
      total_segments: null,
      active_item: null,
      total_items: null,
      item_unit: "segment",
    };
  }
  return {
    state: data.state || "IDLE",
    stage: typeof data.stage === "string" ? data.stage : "None",
    progress: typeof data.progress === "number" ? data.progress : 0,
    overall_pct: typeof data.overall_pct === "number" ? data.overall_pct : (typeof data.progress === "number" ? data.progress : 0),
    speed: data.speed || "1.0x",
    runtime_seconds: typeof data.runtime_seconds === "number" ? data.runtime_seconds : 0,
    pid: typeof data.pid === "number" ? data.pid : null,
    current_file: data.current_file || null,
    fps: typeof data.fps === "number" ? data.fps : 0,
    sub_step: data.sub_step || null,
    sub_step_id: data.sub_step_id || data.sub_step || null,
    sub_step_name: data.sub_step_name || null,
    rendition: data.rendition || null,
    rendition_pct: typeof data.rendition_pct === "number" ? data.rendition_pct : 0,
    eta_str: data.eta_str || null,
    stage_eta_str: data.stage_eta_str || null,
    eta_s: typeof data.eta_s === "number" ? data.eta_s : 0,
    active_segment: data.active_segment ?? data.active_item ?? null,
    total_segments: data.total_segments ?? data.total_items ?? null,
    active_item: data.active_item ?? data.active_segment ?? null,
    total_items: data.total_items ?? data.total_segments ?? null,
    item_unit: data.item_unit || "segment",
  };
}

function sanitizeLogEntry(entry: any): LogEntry {
  return {
    id: typeof entry?.id === "number" ? entry.id : Date.now(),
    timestamp: typeof entry?.timestamp === "string" ? entry.timestamp : new Date().toLocaleTimeString(),
    time_epoch: typeof entry?.time_epoch === "number" ? entry.time_epoch : Date.now() / 1000,
    level: entry?.level === "ERROR" || entry?.level === "WARN" || entry?.level === "SUCCESS" ? entry.level : "INFO",
    message: typeof entry?.message === "string" ? entry.message : String(entry?.message || ""),
    stage: typeof entry?.stage === "string" ? entry.stage : "General",
    payload: entry?.payload,
  };
}

export function useAdminControl() {
  const [status, setStatus] = useState<PipelineStatus>({
    state: "IDLE",
    stage: "None",
    progress: 0,
    overall_pct: 0,
    speed: "1.0x",
    runtime_seconds: 0,
    pid: null,
    current_file: null,
    fps: 0,
    sub_step: null,
    sub_step_id: null,
    sub_step_name: null,
    rendition: null,
    rendition_pct: 0,
    eta_str: null,
    stage_eta_str: null,
    eta_s: 0,
    active_segment: null,
    total_segments: null,
    active_item: null,
    total_items: null,
    item_unit: "segment",
  });

  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [isStreamPaused, setIsStreamPaused] = useState(false);
  const pausedLogsQueueRef = useRef<LogEntry[]>([]);

  const [storage, setStorage] = useState<StorageBreakdown | null>(null);
  const [models, setModels] = useState<Record<string, ModelInfo>>({});
  const [downloadTelemetry, setDownloadTelemetry] = useState<ModelDownloadTelemetry>({
    is_downloading: false,
    current_model: null,
    current_file: null,
    model_name: null,
    percent: 0,
    overall_percent: 0,
    downloaded_bytes: 0,
    total_bytes: 0,
    speed_mbps: 0,
    eta_seconds: 0,
  });
  const [uploads, setUploads] = useState<UploadedFile[]>([]);
  const [isStopping, setIsStopping] = useState(false);
  const [isPurging, setIsPurging] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadSpeed, setUploadSpeed] = useState<string | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);
  const isBackendOfflineRef = useRef<boolean>(false);
  const consecutiveErrorsRef = useRef<number>(0);
  const nextRetryTimeRef = useRef<number>(0);

  const fetchStatus = useCallback(async () => {
    // If backend is deemed offline, back off requests to prevent flooding the console
    if (isBackendOfflineRef.current && Date.now() < nextRetryTimeRef.current) {
      return;
    }
    try {
      const res = await fetch("/api/pipeline/status");
      if (res.ok) {
        const data = await res.json();
        setStatus(sanitizeStatus(data));
        isBackendOfflineRef.current = false;
        consecutiveErrorsRef.current = 0;
      } else {
        consecutiveErrorsRef.current += 1;
        isBackendOfflineRef.current = true;
        const delay = Math.min(15000, 1500 * Math.pow(1.5, Math.min(consecutiveErrorsRef.current, 6)));
        nextRetryTimeRef.current = Date.now() + delay;
      }
    } catch {
      consecutiveErrorsRef.current += 1;
      isBackendOfflineRef.current = true;
      const delay = Math.min(15000, 1500 * Math.pow(1.5, Math.min(consecutiveErrorsRef.current, 6)));
      nextRetryTimeRef.current = Date.now() + delay;
    }
  }, []);

  const fetchStorage = useCallback(async () => {
    if (isBackendOfflineRef.current) return;
    try {
      const res = await fetch("/api/admin/storage");
      if (res.ok) {
        const data = await res.json();
        setStorage(data);
      }
    } catch {}
  }, []);

  const fetchModels = useCallback(async () => {
    if (isBackendOfflineRef.current) return;
    try {
      const res = await fetch("/api/admin/models");
      if (res.ok) {
        const data = await res.json();
        setModels(data);
      }
    } catch {}
  }, []);

  const fetchUploads = useCallback(async () => {
    if (isBackendOfflineRef.current) return;
    try {
      const res = await fetch("/api/admin/uploads");
      if (res.ok) {
        const data = await res.json();
        setUploads(data);
      }
    } catch {}
  }, []);

  const fetchDownloadStatus = useCallback(async () => {
    if (isBackendOfflineRef.current) return;
    try {
      const res = await fetch("/api/admin/models/download/status");
      if (res.ok) {
        const data: ModelDownloadTelemetry = await res.json();
        setDownloadTelemetry(data);
      }
    } catch {}
  }, []);

  const [connectionMode, setConnectionMode] = useState<"sse" | "polling">("sse");
  const lastLogSeqRef = useRef<number>(0);
  const lastLogReceivedTimeRef = useRef<number>(Date.now());
  const seenLogIdsRef = useRef<Set<number>>(new Set());

  const ingestLogs = useCallback((newEntries: LogEntry[]) => {
    if (!newEntries || newEntries.length === 0) return;

    const fresh: LogEntry[] = [];
    for (const rawEntry of newEntries) {
      const entry = sanitizeLogEntry(rawEntry);
      if (entry.id && seenLogIdsRef.current.has(entry.id)) {
        continue;
      }
      if (entry.id) {
        seenLogIdsRef.current.add(entry.id);
        if (entry.id > lastLogSeqRef.current) {
          lastLogSeqRef.current = entry.id;
        }
      }
      fresh.push(entry);

      if (entry.payload && (entry.stage === "ModelDownload" || entry.payload.type?.startsWith("model_"))) {
        const p = entry.payload;
        setDownloadTelemetry({
          is_downloading: p.is_downloading ?? (p.type === "model_progress"),
          current_model: p.current_model || null,
          current_file: p.current_file || null,
          model_name: p.model_name || null,
          percent: p.percent || 0,
          overall_percent: p.overall_percent || 0,
          downloaded_bytes: p.downloaded_bytes || 0,
          total_bytes: p.total_bytes || 0,
          speed_mbps: p.speed_mbps || 0,
          eta_seconds: p.eta_seconds || 0,
        });
        if (p.type === "model_completed" || p.type === "model_cancelled") {
          fetchModels();
          fetchStorage();
        }
      } else if (entry.payload && (entry.payload.overall_pct !== undefined || entry.payload.pct !== undefined || entry.payload.stage || entry.payload.sub_step_name || entry.payload.sub_step)) {
        const p = entry.payload;
        setStatus((prev) => ({
          ...prev,
          state: p.state || (prev.state === "IDLE" ? "RUNNING" : prev.state),
          stage: p.stage || prev.stage,
          overall_pct: typeof p.overall_pct === "number" ? p.overall_pct : (typeof p.pct === "number" ? p.pct : prev.overall_pct),
          progress: typeof p.overall_pct === "number" ? p.overall_pct : (typeof p.pct === "number" ? p.pct : prev.progress),
          sub_step: p.sub_step !== undefined ? p.sub_step : prev.sub_step,
          sub_step_id: p.sub_step_id !== undefined ? p.sub_step_id : (p.sub_step || prev.sub_step_id),
          sub_step_name: p.sub_step_name || prev.sub_step_name,
          rendition: p.rendition || prev.rendition,
          rendition_pct: typeof p.rendition_pct === "number" ? p.rendition_pct : prev.rendition_pct,
          speed: p.speed || prev.speed,
          fps: typeof p.fps === "number" ? p.fps : prev.fps,
          eta_str: p.eta_str || prev.eta_str,
          stage_eta_str: p.stage_eta_str || prev.stage_eta_str,
          active_segment: p.active_segment !== undefined ? p.active_segment : prev.active_segment,
          total_segments: p.total_segments !== undefined ? p.total_segments : prev.total_segments,
          active_item: p.active_item !== undefined ? p.active_item : prev.active_item,
          total_items: p.total_items !== undefined ? p.total_items : prev.total_items,
          item_unit: p.item_unit || prev.item_unit,
        }));
      }
    }

    if (fresh.length === 0) return;
    lastLogReceivedTimeRef.current = Date.now();

    if (isStreamPaused) {
      pausedLogsQueueRef.current.push(...fresh);
      if (pausedLogsQueueRef.current.length > 2000) {
        pausedLogsQueueRef.current = pausedLogsQueueRef.current.slice(-2000);
      }
    } else {
      setLogs((prev) => {
        const combined = [...prev, ...fresh];
        return combined.slice(-5000);
      });
    }
  }, [isStreamPaused, fetchModels, fetchStorage]);

  const pollLogs = useCallback(async () => {
    if (isBackendOfflineRef.current) return;
    try {
      const res = await fetch(`/api/pipeline/logs?since_seq=${lastLogSeqRef.current}&limit=100`);
      if (res.ok) {
        const data = await res.json();
        if (data.logs && data.logs.length > 0) {
          ingestLogs(data.logs);
        }
      }
    } catch {}
  }, [ingestLogs]);

  const prevStatusStateRef = useRef<string>("IDLE");

  useEffect(() => {
    fetchStatus();
    fetchStorage();
    fetchModels();
    fetchUploads();
    fetchDownloadStatus();

    // Initial logs fetch via REST to populate immediate buffer
    pollLogs();

    const statusInterval = setInterval(fetchStatus, 1200);
    const uploadsInterval = setInterval(fetchUploads, 3000);

    const setupEventSource = () => {
      if (isBackendOfflineRef.current) return null;
      try {
        const es = new EventSource("/api/pipeline/logs/stream");
        eventSourceRef.current = es;

        es.onopen = () => {
          setConnectionMode("sse");
        };

        es.onmessage = (event) => {
          try {
            const raw = JSON.parse(event.data);
            setConnectionMode("sse");
            ingestLogs([raw]);
          } catch {}
        };

        es.onerror = () => {
          setConnectionMode("polling");
          if (eventSourceRef.current) {
            eventSourceRef.current.close();
            eventSourceRef.current = null;
          }
        };
        return es;
      } catch {
        setConnectionMode("polling");
        return null;
      }
    };

    setupEventSource();

    // Watchdog interval: if SSE has been idle or closed while backend is online, poll REST or re-establish SSE
    const watchdogInterval = setInterval(() => {
      if (isBackendOfflineRef.current) return;
      const idleTime = Date.now() - lastLogReceivedTimeRef.current;
      if (!eventSourceRef.current) {
        setupEventSource();
      } else if (idleTime > 2500 || eventSourceRef.current.readyState !== EventSource.OPEN) {
        setConnectionMode("polling");
        pollLogs();
      }
    }, 1200);

    return () => {
      clearInterval(statusInterval);
      clearInterval(uploadsInterval);
      clearInterval(watchdogInterval);
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
    };
  }, [fetchStatus, fetchStorage, fetchModels, fetchUploads, fetchDownloadStatus, pollLogs, ingestLogs]);

  // Polling fallback while actively downloading models
  useEffect(() => {
    if (!downloadTelemetry.is_downloading) return;
    const interval = setInterval(fetchDownloadStatus, 1000);
    return () => clearInterval(interval);
  }, [downloadTelemetry.is_downloading, fetchDownloadStatus]);

  // Reactive listener for pipeline state transitions
  useEffect(() => {
    if (status.state === "COMPLETED" && prevStatusStateRef.current !== "COMPLETED") {
      fetchUploads();
      fetchStorage();
      fetchModels();
      broadcastMediaUpdated();
    }
    prevStatusStateRef.current = status.state;
  }, [status.state, fetchUploads, fetchStorage, fetchModels]);

  const toggleStreamPause = () => {
    setIsStreamPaused((prev) => {
      const nextState = !prev;
      if (!nextState && pausedLogsQueueRef.current.length > 0) {
        setLogs((curr) => [...curr.slice(-999 + pausedLogsQueueRef.current.length), ...pausedLogsQueueRef.current]);
        pausedLogsQueueRef.current = [];
      }
      return nextState;
    });
  };

  const clearLogs = () => {
    setLogs([]);
    pausedLogsQueueRef.current = [];
    seenLogIdsRef.current.clear();
  };

  const startPipeline = async (inputFile?: string, subtitleFile?: string) => {
    try {
      const res = await fetch("/api/pipeline/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          input_file: inputFile || null,
          subtitle_file: subtitleFile || null,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        await fetchStatus();
        await fetchUploads();
        // Burst poll every 150ms for the first 2.5s to immediately catch sub-second (0.77s) completions
        for (let i = 0; i < 15; i++) {
          await new Promise((r) => setTimeout(r, 150));
          await fetchStatus();
        }
      }
      return data;
    } catch (e) {
      console.error("Failed to start pipeline:", e);
    }
  };

  const stopPipeline = async () => {
    setIsStopping(true);
    try {
      const res = await fetch("/api/pipeline/stop", { method: "POST" });
      const data = await res.json();
      setStatus((prev) => ({
        ...prev,
        state: "STOPPED",
        stage: "Terminated",
        progress: 0,
        speed: "1.0x",
        fps: 0,
      }));
      for (let i = 0; i < 4; i++) {
        await new Promise((r) => setTimeout(r, 120));
        await fetchStatus();
      }
      return data;
    } catch (e) {
      console.error("Failed to stop pipeline:", e);
    } finally {
      setIsStopping(false);
    }
  };

  const purge = async (target: string, force: boolean = true) => {
    setIsPurging(true);
    try {
      const res = await fetch("/api/admin/purge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target, force }),
      });
      const data = await res.json();
      await fetchStorage();
      await fetchModels();
      await fetchUploads();
      return data;
    } catch (e) {
      console.error("Purge error:", e);
    } finally {
      setIsPurging(false);
    }
  };

  const triggerDownloadModels = async () => {
    try {
      setDownloadTelemetry((prev) => ({ ...prev, is_downloading: true }));
      const res = await fetch("/api/admin/models/download", { method: "POST" });
      if (res.ok) {
        await fetchDownloadStatus();
      }
      await fetchModels();
    } catch (e) {
      console.error("Failed to trigger model download:", e);
    }
  };

  const cancelDownloadModels = async () => {
    try {
      await fetch("/api/admin/models/download/cancel", { method: "POST" });
      await fetchDownloadStatus();
      await fetchModels();
    } catch (e) {
      console.error("Failed to cancel model download:", e);
    }
  };

  const uploadMovie = async (file: File, autoStart: boolean = false, targetMovie?: string): Promise<any> => {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const formData = new FormData();
      formData.append("file", file);
      formData.append("auto_start", autoStart ? "true" : "false");
      if (targetMovie) {
        formData.append("target_movie", targetMovie);
      }

      let startTime = Date.now();

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) {
          const percent = Math.round((event.loaded / event.total) * 100);
          setUploadProgress(percent);
          const elapsedSec = (Date.now() - startTime) / 1000;
          if (elapsedSec > 0.5) {
            const bytesPerSec = event.loaded / elapsedSec;
            const mbPerSec = (bytesPerSec / (1024 * 1024)).toFixed(1);
            setUploadSpeed(`${mbPerSec} MB/s`);
          }
        }
      };

      xhr.onload = async () => {
        setUploadProgress(null);
        setUploadSpeed(null);
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const data = JSON.parse(xhr.responseText);
            await fetchUploads();
            await fetchStorage();
            if (autoStart) await fetchStatus();
            resolve(data);
          } catch {
            resolve({ status: "uploaded" });
          }
        } else {
          let errMsg = `Upload failed (${xhr.status})`;
          try {
            const errObj = JSON.parse(xhr.responseText);
            if (errObj.detail) errMsg = errObj.detail;
          } catch {
            if (xhr.responseText) errMsg += `: ${xhr.responseText.slice(0, 100)}`;
          }
          reject(new Error(errMsg));
        }
      };

      xhr.onerror = () => {
        setUploadProgress(null);
        setUploadSpeed(null);
        reject(new Error("Network connection lost during file transmission."));
      };

      // Direct connection to FastAPI on port 8000 bypasses Next.js proxy body limits completely
      const uploadUrl =
        typeof window !== "undefined" && window.location.port === "3000"
          ? `${window.location.protocol}//${window.location.hostname}:8000/api/admin/upload`
          : "/api/admin/upload";

      xhr.open("POST", uploadUrl);
      xhr.send(formData);
    });
  };

  const deleteUpload = async (filename: string, deleteMedia = true) => {
    try {
      const res = await fetch(
        `/api/admin/uploads/${encodeURIComponent(filename)}?delete_media=${deleteMedia ? "true" : "false"}`,
        { method: "DELETE" }
      );
      const data = await res.json();
      await fetchUploads();
      await fetchStorage();
      broadcastMediaUpdated();
      return data;
    } catch (e) {
      console.error("Delete upload error:", e);
    }
  };

  const deleteMediaPackage = async (mediaId: string) => {
    try {
      const res = await fetch(`/api/admin/media/${encodeURIComponent(mediaId)}`, {
        method: "DELETE",
      });
      const data = await res.json();
      await fetchUploads();
      await fetchStorage();
      broadcastMediaUpdated();
      return data;
    } catch (e) {
      console.error("Delete media package error:", e);
    }
  };

  return {
    status,
    logs,
    connectionMode,
    isStreamPaused,
    storage,
    models,
    downloadTelemetry,
    uploads,
    isStopping,
    isPurging,
    uploadProgress,
    uploadSpeed,
    startPipeline,
    stopPipeline,
    purge,
    triggerDownloadModels,
    cancelDownloadModels,
    uploadMovie,
    deleteUpload,
    deleteMediaPackage,
    toggleStreamPause,
    clearLogs,
    refreshStatus: fetchStatus,
    refreshStorage: fetchStorage,
    refreshModels: fetchModels,
    refreshUploads: fetchUploads,
  };
}

