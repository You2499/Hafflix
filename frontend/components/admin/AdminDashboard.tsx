"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useAdminControl } from "@/hooks/useAdminControl";
import { MediaLibrarySection } from "./MediaLibrarySection";
import { PipelineMonitorSection } from "./PipelineMonitorSection";
import { StoragePurgeSection } from "./StoragePurgeSection";
import { LiveTerminalSection } from "./LiveTerminalSection";
import { AdminDiagnosticsSection } from "./AdminDiagnosticsSection";
import { Film, Activity, HardDrive, Terminal, Square, ArrowLeft } from "lucide-react";

export type AdminTab = "movies" | "pipeline" | "storage" | "logs" | "diagnostics";

interface ErrorBoundaryProps {
  children: React.ReactNode;
  tabName: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

class AdminTabErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error(`[AdminTabErrorBoundary] Error in tab "${this.props.tabName}":`, error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="p-6 rounded-xl border border-red-500/40 bg-red-950/20 text-red-200">
          <h3 className="text-sm font-semibold text-red-300">
            Error displaying {this.props.tabName}
          </h3>
          <p className="text-xs text-zinc-400 mt-1">
            {this.state.error?.message || "An unexpected error occurred in this tab."}
          </p>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, error: null })}
            className="mt-3 px-3 py-1 bg-red-900/60 hover:bg-red-800 text-xs rounded border border-red-700 text-white font-mono"
          >
            Retry Tab
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

interface AdminDashboardProps {
  isModal?: boolean;
  isOpen?: boolean;
  onClose?: () => void;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  isModal = false,
  isOpen = true,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<AdminTab>("movies");

  const {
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
    toggleStreamPause,
    clearLogs,
    refreshStorage,
  } = useAdminControl();

  if (isModal && !isOpen) return null;

  const isRunning = status.state === "RUNNING" || status.state === "STOPPING";

  const getStatusPill = () => {
    switch (status.state) {
      case "RUNNING":
      case "STOPPING":
        return {
          label: status.state === "STOPPING" ? "Stopping" : "Processing",
          dotClass: "bg-emerald-400",
          badgeClass: "border-emerald-500/30 bg-emerald-500/10 text-emerald-400",
        };
      case "COMPLETED":
        return {
          label: "Ready",
          dotClass: "bg-blue-400",
          badgeClass: "border-blue-500/30 bg-blue-500/10 text-blue-400",
        };
      case "FAILED":
        return {
          label: "Failed",
          dotClass: "bg-red-400",
          badgeClass: "border-red-500/30 bg-red-500/10 text-red-400",
        };
      case "IDLE":
      case "STOPPED":
      default:
        return {
          label: "Idle",
          dotClass: "bg-zinc-400",
          badgeClass: "border-zinc-700 bg-zinc-800 text-zinc-400",
        };
    }
  };

  const statusPill = getStatusPill();

  const tabs: {
    id: AdminTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    count?: number | string;
  }[] = [
    {
      id: "movies",
      label: "Movies",
      icon: Film,
      count: uploads.length > 0 ? uploads.length : undefined,
    },
    {
      id: "pipeline",
      label: "Pipeline",
      icon: Activity,
      count: isRunning ? "Active" : undefined,
    },
    {
      id: "storage",
      label: "Storage",
      icon: HardDrive,
    },
    {
      id: "logs",
      label: "Logs",
      icon: Terminal,
      count: logs.length > 0 ? logs.length : undefined,
    },
    {
      id: "diagnostics",
      label: "Diagnostics",
      icon: Activity,
    },
  ];

  const content = (
    <div className="w-full max-w-6xl h-[88vh] max-h-[900px] min-h-[640px] flex flex-col rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl overflow-hidden mx-auto">
      {/* Topbar */}
      <header className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b border-zinc-800 bg-zinc-900/60 shrink-0">
        <div className="flex items-center space-x-3">
          <Link
            href="/"
            className="flex items-center space-x-1 text-xs text-zinc-400 hover:text-white transition-colors mr-2 pr-3 border-r border-zinc-800"
            title="Return to Cinema Player"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Cinema</span>
          </Link>

          <h1 className="text-base font-semibold tracking-tight text-white font-sans">
            Hafflix Admin
          </h1>

          {/* Live Process Status Pill */}
          <span
            className={`inline-flex items-center space-x-1.5 px-2.5 py-0.5 rounded-full border text-xs font-medium ${statusPill.badgeClass}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${statusPill.dotClass}`} />
            <span>{statusPill.label}</span>
          </span>
        </div>

        <div className="flex items-center space-x-2">
          {/* Quick Stop button if process is active */}
          {isRunning && (
            <button
              type="button"
              onClick={stopPipeline}
              disabled={isStopping}
              className="flex items-center space-x-1.5 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-red-400 hover:bg-red-500/20 disabled:opacity-50 transition-colors"
              title="Stop active video processing"
            >
              <Square className="h-3.5 w-3.5 fill-red-400" />
              <span>{isStopping ? "Stopping..." : "Stop"}</span>
            </button>
          )}

          {isModal && onClose && (
            <button
              type="button"
              onClick={onClose}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors"
              title="Close (Esc)"
              aria-label="Close Admin Modal"
            >
              ×
            </button>
          )}
        </div>
      </header>

      {/* Tab Navigation */}
      <nav className="flex items-center space-x-1 px-6 pt-3 pb-2 border-b border-zinc-800 bg-zinc-950 overflow-x-auto shrink-0">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center space-x-2 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                isActive
                  ? "bg-zinc-800 text-white font-semibold"
                  : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900"
              }`}
            >
              <Icon className={`h-4 w-4 ${isActive ? "text-white" : "text-zinc-400"}`} />
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <span
                  className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                    isActive
                      ? "bg-zinc-700 text-zinc-200"
                      : "bg-zinc-900 text-zinc-500 border border-zinc-800"
                  }`}
                >
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Workspace Content */}
      <main className="flex-1 overflow-y-auto p-6 bg-zinc-950">
        <div className={activeTab === "movies" ? "block" : "hidden"}>
          <AdminTabErrorBoundary tabName="Movies">
            <MediaLibrarySection
              uploads={uploads}
              uploadProgress={uploadProgress}
              uploadSpeed={uploadSpeed}
              onUpload={uploadMovie}
              onDeleteUpload={deleteUpload}
              onStartPipeline={startPipeline}
              isProcessing={isRunning}
              onSwitchTab={setActiveTab}
            />
          </AdminTabErrorBoundary>
        </div>

        <div className={activeTab === "pipeline" ? "block" : "hidden"}>
          <AdminTabErrorBoundary tabName="Pipeline">
            <PipelineMonitorSection
              status={status}
              isStopping={isStopping}
              onStart={startPipeline}
              onStop={stopPipeline}
            />
          </AdminTabErrorBoundary>
        </div>

        <div className={activeTab === "storage" ? "block" : "hidden"}>
          <AdminTabErrorBoundary tabName="Storage">
            <StoragePurgeSection
              storage={storage}
              models={models}
              downloadTelemetry={downloadTelemetry}
              isPurging={isPurging}
              onPurge={purge}
              onDownloadModels={triggerDownloadModels}
              onCancelDownload={cancelDownloadModels}
              onRefresh={refreshStorage}
            />
          </AdminTabErrorBoundary>
        </div>

        <div className={activeTab === "logs" ? "block h-full" : "hidden"}>
          <AdminTabErrorBoundary tabName="Logs">
            <LiveTerminalSection
              logs={logs}
              connectionMode={connectionMode}
              isStreamPaused={isStreamPaused}
              onToggleStreamPause={toggleStreamPause}
              onClearLogs={clearLogs}
            />
          </AdminTabErrorBoundary>
        </div>

        <div className={activeTab === "diagnostics" ? "block" : "hidden"}>
          <AdminTabErrorBoundary tabName="Diagnostics">
            <AdminDiagnosticsSection />
          </AdminTabErrorBoundary>
        </div>
      </main>
    </div>
  );

  if (isModal) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-6">
        {content}
      </div>
    );
  }

  return (
    <div className="h-screen w-full bg-[#08080A] text-white p-4 sm:p-6 flex flex-col items-center justify-center overflow-hidden">
      {content}
    </div>
  );
};
