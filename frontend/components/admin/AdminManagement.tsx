"use client";

import React, { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { IngestPanel } from "./IngestPanel";
import { LiveProcessingDashboard } from "./LiveProcessingDashboard";
import { QueueManager } from "./QueueManager";
import { LibraryManager } from "./LibraryManager";
import { MetadataManager } from "./MetadataManager";
import { CreditRollSection } from "./CreditRollSection";
import { DatabaseManager } from "./DatabaseManager";
import { UsersManager } from "./UsersManager";
import { IntelligenceManager } from "./IntelligenceManager";
import { FlagsManager } from "./FlagsManager";
import { useAdminOperations } from "@/hooks/useAdminOperations";

export type AdminTab = "ingest" | "processing" | "queue" | "library" | "metadata" | "database" | "system";

type VisibleTab = "ingest" | "processing" | "library" | "database" | "users" | "intelligence" | "flags";

const TAB_HEADERS: Record<VisibleTab, { title: string; desc: string }> = {
  ingest: { title: "Ingest", desc: "Drop a master file or point at data/input/." },
  processing: { title: "Processing", desc: "Jobs waiting and running. Select a job to inspect stages, metrics, and logs." },
  library: { title: "Library", desc: "Playable titles and artwork. Delete removes files." },
  database: { title: "Database", desc: "Records, storage, and maintenance." },
  users: { title: "Users", desc: "Accounts, activity, watch state, and support actions. Select a user to inspect." },
  intelligence: { title: "Intelligence", desc: "Hafflix Intelligence observatory — vectors, taste, hero math, and gaps. Read-only." },
  flags: { title: "Flags", desc: "Feature flags, live. Toggle capabilities per profile or for everyone — watching screens update with no refresh." },
};

function normalizeTab(raw: string | null): VisibleTab {
  if (raw === "processing" || raw === "queue") return "processing";
  if (raw === "library" || raw === "metadata") return "library";
  if (raw === "database") return "database";
  if (raw === "users") return "users";
  if (raw === "intelligence") return "intelligence";
  if (raw === "flags") return "flags";
  return "ingest";
}

export function AdminManagement() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawTab = searchParams.get("tab");
  const initialJobId = searchParams.get("jobId");

  const activeTab = normalizeTab(rawTab);

  const ops = useAdminOperations();

  // Shared title selection: the Metadata dropdown owns picking; the credit
  // section below follows the same title instead of adding a second picker.
  const [selectedTitleId, setSelectedTitleId] = useState<string | null>(null);

  const { selectedJobId, setSelectedJobId } = ops;
  useEffect(() => {
    if (initialJobId && initialJobId !== selectedJobId) {
      setSelectedJobId(initialJobId);
    }
  }, [initialJobId, selectedJobId, setSelectedJobId]);

  const setActiveTab = (tab: VisibleTab) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("tab", tab);
    router.push(`/admin?${params.toString()}`);
  };

  const header = TAB_HEADERS[activeTab];

  return (
    <div className="space-y-6 font-sans">
      {/* Docked title block: sticky under the nav so the section title can
          never slide beneath the tabs — the two move as one solid unit and
          everything below disappears behind opaque canvas. */}
      <div
        className="sticky top-[96px] z-40 bg-[#0F0F0F] py-4 md:top-16"
        style={{ backgroundColor: "#0F0F0F", isolation: "isolate" }}
      >
        <h1 className="font-sans text-[20px] font-semibold tracking-[-0.02em] text-white">
          {header.title}
        </h1>
        <p className="mt-1 hidden max-w-[72ch] font-sans text-[13px] text-[#A8A8A8] sm:block">
          {header.desc}
        </p>
      </div>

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
          isLoading={ops.isLoading}
          onSwitchToProcessing={() => setActiveTab("processing")}
        />
      )}

      {activeTab === "processing" && (
        <div className="space-y-6">
          <QueueManager
            jobs={ops.jobs}
            isLoading={ops.isLoading}
            onSelectJob={(id) => {
              ops.setSelectedJobId(id);
            }}
            onCancelJob={ops.cancelJob}
            onRetryJob={ops.retryJob}
            onResumeJob={ops.resumeJob}
            onClearCompleted={ops.clearCompletedJobs}
          />
          <LiveProcessingDashboard
            isLoading={ops.isLoading}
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
        </div>
      )}

      {activeTab === "library" && (
        <div className="space-y-6">
          <LibraryManager
            library={ops.library}
            isLoading={ops.isLoading}
            onSetSpotlight={ops.setSpotlight}
            onRefresh={ops.refreshData}
          />
          <MetadataManager selectedAssetId={selectedTitleId} onSelectAssetId={setSelectedTitleId} />
          <CreditRollSection library={ops.library} selectedId={selectedTitleId} />
        </div>
      )}

      {activeTab === "database" && (
        <DatabaseManager onDataChanged={ops.refreshData} />
      )}

      {activeTab === "users" && (
        <UsersManager />
      )}

      {activeTab === "intelligence" && (
        <IntelligenceManager />
      )}

      {activeTab === "flags" && (
        <FlagsManager />
      )}
    </div>
  );
}
