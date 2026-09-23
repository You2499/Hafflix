"use client";

import React, { useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Film, HardDrive, Layers, Terminal, Cpu, Database, Image as ImageIcon } from "lucide-react";
import { IngestPanel } from "./IngestPanel";
import { LiveProcessingDashboard } from "./LiveProcessingDashboard";
import { QueueManager } from "./QueueManager";
import { LibraryManager } from "./LibraryManager";
import { MetadataManager } from "./MetadataManager";
import { DatabaseManager } from "./DatabaseManager";
import { SystemStatusPanel } from "./SystemStatusPanel";
import { useAdminOperations } from "@/hooks/useAdminOperations";

export type AdminTab = "ingest" | "processing" | "queue" | "library" | "metadata" | "database" | "system";

export function AdminManagement() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawTab = searchParams.get("tab") as AdminTab | null;
  const initialJobId = searchParams.get("jobId");

  const activeTab: AdminTab =
    rawTab && ["ingest", "processing", "queue", "library", "metadata", "database", "system"].includes(rawTab)
      ? rawTab
      : "ingest";

  const ops = useAdminOperations();

  // If jobId is present in URL, select it in ops
  const { selectedJobId, setSelectedJobId } = ops;
  useEffect(() => {
    if (initialJobId && initialJobId !== selectedJobId) {
      setSelectedJobId(initialJobId);
    }
  }, [initialJobId, selectedJobId, setSelectedJobId]);

  const setActiveTab = (tab: AdminTab) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("tab", tab);
    router.push(`/admin?${params.toString()}`);
  };

  const activeJobsCount = ops.jobs.filter(
    (j) => j.status === "RUNNING" || j.status === "QUEUED"
  ).length;

  return (
    <div className="space-y-6">
      {/* Tab Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-architectural-subtle pb-3">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab("ingest")}
            className={`flex items-center gap-2 rounded px-3.5 py-1.5 text-xs font-medium transition-colors ${
              activeTab === "ingest"
                ? "bg-card text-white border border-architectural-subtle"
                : "text-text-secondary hover:text-white hover:bg-card-hover"
            }`}
          >
            <HardDrive className="h-3.5 w-3.5" />
            <span>Ingest</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("processing")}
            className={`flex items-center gap-2 rounded px-3.5 py-1.5 text-xs font-medium transition-colors ${
              activeTab === "processing"
                ? "bg-card text-white border border-architectural-subtle"
                : "text-text-secondary hover:text-white hover:bg-card-hover"
            }`}
          >
            <Terminal className="h-3.5 w-3.5" />
            <span>Live Processing</span>
            {activeJobsCount > 0 && (
              <span className="badge-active rounded px-1.5 py-0.2 font-mono text-[10px] font-semibold tabular-nums">
                {activeJobsCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("queue")}
            className={`flex items-center gap-2 rounded px-3.5 py-1.5 text-xs font-medium transition-colors ${
              activeTab === "queue"
                ? "bg-card text-white border border-architectural-subtle"
                : "text-text-secondary hover:text-white hover:bg-card-hover"
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            <span>Queue</span>
            {ops.jobs.length > 0 && (
              <span className="rounded border border-architectural-subtle bg-surface px-1.5 py-0.2 font-mono text-[10px] text-text-tertiary tabular-nums">
                {ops.jobs.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("library")}
            className={`flex items-center gap-2 rounded px-3.5 py-1.5 text-xs font-medium transition-colors ${
              activeTab === "library"
                ? "bg-card text-white border border-architectural-subtle"
                : "text-text-secondary hover:text-white hover:bg-card-hover"
            }`}
          >
            <Film className="h-3.5 w-3.5" />
            <span>Library</span>
            <span className="rounded border border-architectural-subtle bg-surface px-1.5 py-0.2 font-mono text-[10px] text-text-tertiary tabular-nums">
              {ops.library.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("metadata")}
            className={`flex items-center gap-2 rounded px-3.5 py-1.5 text-xs font-medium transition-colors ${
              activeTab === "metadata"
                ? "bg-card text-white border border-architectural-subtle"
                : "text-text-secondary hover:text-white hover:bg-card-hover"
            }`}
          >
            <ImageIcon className="h-3.5 w-3.5" />
            <span>Metadata</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("database")}
            className={`flex items-center gap-2 rounded px-3.5 py-1.5 text-xs font-medium transition-colors ${
              activeTab === "database"
                ? "bg-card text-white border border-architectural-subtle"
                : "text-text-secondary hover:text-white hover:bg-card-hover"
            }`}
          >
            <Database className="h-3.5 w-3.5" />
            <span>Database</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("system")}
            className={`flex items-center gap-2 rounded px-3.5 py-1.5 text-xs font-medium transition-colors ${
              activeTab === "system"
                ? "bg-card text-white border border-architectural-subtle"
                : "text-text-secondary hover:text-white hover:bg-card-hover"
            }`}
          >
            <Cpu className="h-3.5 w-3.5" />
            <span>System Telemetry</span>
          </button>
        </div>

        {/* Global Connection & Status Badge */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5 font-mono text-xs text-text-secondary">
            <span className="h-2 w-2 rounded-full bg-status-completed" />
            <span>Engine Online</span>
          </div>
        </div>
      </div>

      {/* Tab Panels */}
      {activeTab === "ingest" && (
        <IngestPanel
          localFiles={ops.localFiles}
          onRefreshLocal={ops.refreshLocalFiles}
          onIngestLocal={ops.ingestLocalFile}
          onUploadBrowser={ops.uploadBrowserFile}
          isUploading={ops.isUploading}
          uploadProgress={ops.uploadProgress}
          uploadSpeed={ops.uploadSpeed}
          statusMessage={ops.statusMessage}
          onSwitchToProcessing={() => setActiveTab("processing")}
        />
      )}

      {activeTab === "processing" && (
        <LiveProcessingDashboard
          activeJob={ops.activeJob}
          jobs={ops.jobs}
          stages={ops.stages}
          onSelectJob={ops.setSelectedJobId}
          logs={ops.logs}
          metrics={ops.metrics}
          isStreamPaused={ops.isStreamPaused}
          onTogglePause={ops.togglePauseStream}
          onClearLogs={ops.clearLogs}
          onCancelJob={ops.cancelJob}
          onRetryJob={ops.retryJob}
          onResumeJob={ops.resumeJob}
        />
      )}

      {activeTab === "queue" && (
        <QueueManager
          jobs={ops.jobs}
          onSelectJob={(id) => {
            ops.setSelectedJobId(id);
            setActiveTab("processing");
          }}
          onCancelJob={ops.cancelJob}
          onRetryJob={ops.retryJob}
          onResumeJob={ops.resumeJob}
          onClearCompleted={ops.clearCompletedJobs}
        />
      )}

      {activeTab === "library" && (
        <LibraryManager
          library={ops.library}
          onDeleteMovie={ops.deleteMovie}
        />
      )}

      {activeTab === "metadata" && <MetadataManager />}

      {activeTab === "database" && (
        <DatabaseManager onDataChanged={ops.refreshData} />
      )}

      {activeTab === "system" && <SystemStatusPanel />}
    </div>
  );
}
