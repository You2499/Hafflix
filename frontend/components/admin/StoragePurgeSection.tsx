// frontend/components/admin/StoragePurgeSection.tsx
"use client";

import React, { useState } from "react";
import { ModelDownloadTelemetry, ModelInfo, StorageBreakdown } from "@/types/admin";
import {
  HardDrive,
  Trash2,
  DownloadCloud,
  AlertTriangle,
  RefreshCw,
  CheckCircle2,
  XCircle,
  FolderArchive,
  Database,
  Cpu,
  Layers,
  FileVideo,
  X,
  Loader2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";

interface StoragePurgeSectionProps {
  storage: StorageBreakdown | null;
  models: Record<string, ModelInfo>;
  downloadTelemetry?: ModelDownloadTelemetry;
  isPurging: boolean;
  onPurge: (target: string, force?: boolean) => Promise<any>;
  onDownloadModels: () => Promise<any>;
  onCancelDownload?: () => Promise<any>;
  onRefresh: () => void;
}

export const StoragePurgeSection: React.FC<StoragePurgeSectionProps> = ({
  storage,
  models,
  downloadTelemetry,
  isPurging,
  onPurge,
  onDownloadModels,
  onCancelDownload,
  onRefresh,
}) => {
  const [confirmTarget, setConfirmTarget] = useState<string | null>(null);
  const [confirmationInput, setConfirmationInput] = useState("");
  const [isLocalDownloading, setIsLocalDownloading] = useState(false);

  const isDownloading = downloadTelemetry?.is_downloading || isLocalDownloading;

  const handleConfirmPurge = async () => {
    if (!confirmTarget) return;
    if (confirmTarget === "all" && confirmationInput !== "PURGE ALL") {
      return;
    }
    await onPurge(confirmTarget, true);
    setConfirmTarget(null);
    setConfirmationInput("");
  };

  const handleDownload = async () => {
    setIsLocalDownloading(true);
    try {
      await onDownloadModels();
    } finally {
      setIsLocalDownloading(false);
    }
  };

  const modelsMb = storage?.models?.mb || 0;
  const cacheMb = storage?.cache?.mb || 0;
  const mediaMb = storage?.media?.mb || 0;
  const uploadsMb = storage?.uploads?.mb || 0;
  const freeGb = storage?.disk?.free_gb || 0;
  const totalGb = storage?.disk?.total_gb || 0;

  const storageCards = [
    {
      id: "models",
      title: "Model Weights",
      path: "backend/.models/",
      mb: modelsMb,
      unit: "MB",
      icon: Cpu,
      purgeLabel: "Purge Models",
      desc: "Neural network weights (Whisper, Demucs, YuNet, Wav2Vec2)",
    },
    {
      id: "cache",
      title: "Scratch Cache",
      path: "backend/.cache/",
      mb: cacheMb,
      unit: "MB",
      icon: Layers,
      purgeLabel: "Purge Cache",
      desc: "Intermediary FFTs, VAD cross-correlations, temporary frames",
    },
    {
      id: "uploads",
      title: "Source Uploads",
      path: "data/input/",
      mb: uploadsMb,
      unit: "MB",
      icon: FileVideo,
      purgeLabel: "Purge Uploads",
      desc: "Raw ingested movie files (.mkv, .mp4) & external subtitles",
    },
    {
      id: "media",
      title: "Generated Media",
      path: "data/media/",
      mb: mediaMb,
      unit: "MB",
      icon: FolderArchive,
      purgeLabel: "Purge Media",
      desc: "HLS fMP4 segments, audio stems, WebP sprites, JSON metadata",
    },
    {
      id: "all",
      title: "Host Disk Free",
      path: "System Storage",
      mb: freeGb,
      unit: "GB",
      icon: HardDrive,
      purgeLabel: "Factory Reset",
      desc: `Total: ${totalGb} GB across local volume`,
      isDestructive: true,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header telemetry & refresh */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-zinc-800 bg-zinc-950/70 p-5">
        <div>
          <div className="flex items-center space-x-2">
            <HardDrive className="h-4 w-4 text-zinc-300" />
            <h2 className="text-sm font-semibold tracking-tight text-white uppercase font-mono">
              Storage & Model Weights Lifecycle
            </h2>
          </div>
          <p className="mt-1 text-xs text-zinc-400">
            100% project-isolated neural models, temporary caches, uploaded movies, and generated media streams.
          </p>
        </div>

        <div className="flex items-center space-x-3">
          <Button
            variant="outline"
            size="sm"
            onClick={onRefresh}
            className="flex items-center space-x-1.5 text-xs text-zinc-300 hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh Metrics</span>
          </Button>
        </div>
      </div>

      {/* 5-Column Storage Metric Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        {storageCards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.id}
              className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 flex flex-col justify-between space-y-3"
            >
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-mono text-zinc-400 font-medium">
                    {card.title}
                  </span>
                  <Icon className="h-3.5 w-3.5 text-zinc-500" />
                </div>
                <div className="mt-2 font-mono text-xl font-bold tracking-tight text-white">
                  {card.mb}{" "}
                  <span className="text-xs font-normal text-zinc-400">{card.unit}</span>
                </div>
                <div className="text-[11px] font-mono text-zinc-500 mt-1 truncate" title={card.path}>
                  {card.path}
                </div>
                <p className="text-[11px] text-zinc-400 mt-1.5 leading-tight line-clamp-2">
                  {card.desc}
                </p>
              </div>

              <Button
                variant={card.isDestructive ? "destructive" : "outline"}
                size="sm"
                onClick={() => {
                  setConfirmTarget(card.id);
                  setConfirmationInput("");
                }}
                disabled={isPurging}
                className="w-full text-xs font-mono flex items-center justify-center space-x-1.5"
              >
                <Trash2 className="h-3 w-3" />
                <span>{card.purgeLabel}</span>
              </Button>
            </div>
          );
        })}
      </div>

      {/* Model Registry List */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center space-x-2">
              <Database className="h-4 w-4 text-zinc-300" />
              <h3 className="text-sm font-semibold tracking-tight text-white">
                Project-Isolated Neural Models
              </h3>
            </div>
            <p className="text-xs text-zinc-400 mt-1">
              Guaranteed isolation inside <code className="text-zinc-300">backend/.models/</code>. Never pollutes user home or global cache directories.
            </p>
          </div>

          <Button
            variant="secondary"
            size="sm"
            onClick={handleDownload}
            disabled={isDownloading}
            className="flex items-center space-x-2 text-xs font-mono"
          >
            <DownloadCloud className="h-3.5 w-3.5" />
            <span>{isDownloading ? "Downloading..." : "Download Missing Models"}</span>
          </Button>
        </div>

        {/* Live Download Telemetry Card */}
        {isDownloading && (
          <div className="rounded-lg border border-zinc-700 bg-zinc-900/80 p-4 space-y-3 font-mono text-xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <Loader2 className="h-3.5 w-3.5 text-zinc-300 animate-spin" />
                <span className="font-semibold text-zinc-200">
                  {downloadTelemetry?.model_name || "Downloading Models..."}
                </span>
                {downloadTelemetry?.current_file && (
                  <span className="text-[11px] text-zinc-400">
                    ({downloadTelemetry.current_file})
                  </span>
                )}
              </div>
              {onCancelDownload && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onCancelDownload}
                  className="h-6 px-2 text-[11px] text-zinc-400 hover:text-red-400 hover:bg-red-500/10"
                >
                  <X className="h-3 w-3 mr-1" />
                  Cancel
                </Button>
              )}
            </div>

            <Progress value={downloadTelemetry?.percent || 0} />

            <div className="flex flex-wrap items-center justify-between text-[11px] text-zinc-400 gap-2">
              <div>
                {downloadTelemetry?.total_bytes && downloadTelemetry.total_bytes > 0 ? (
                  <span>
                    {(downloadTelemetry.downloaded_bytes / (1024 * 1024)).toFixed(1)} MB / {(downloadTelemetry.total_bytes / (1024 * 1024)).toFixed(1)} MB ({downloadTelemetry.percent.toFixed(1)}%)
                  </span>
                ) : (
                  <span>Connecting to model source...</span>
                )}
              </div>
              <div className="flex items-center space-x-3">
                {downloadTelemetry?.speed_mbps !== undefined && downloadTelemetry.speed_mbps > 0 && (
                  <span>{downloadTelemetry.speed_mbps.toFixed(1)} Mbps</span>
                )}
                {downloadTelemetry?.eta_seconds !== undefined && downloadTelemetry.eta_seconds > 0 && (
                  <span>ETA: {downloadTelemetry.eta_seconds}s</span>
                )}
              </div>
            </div>
          </div>
        )}

        <div className="space-y-2.5">
          {Object.keys(models).length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500 font-mono">
              Checking model registry state...
            </div>
          ) : (
            Object.entries(models).map(([key, info]) => {
              const isReady = info.status === "ready" || info.is_valid;
              return (
                <div
                  key={key}
                  className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg border border-zinc-850 bg-zinc-900/60 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex items-center space-x-2">
                      <span className="font-semibold text-zinc-200">{info.name}</span>
                      <Badge
                        variant={isReady ? "default" : "destructive"}
                        className="text-[10px] font-mono uppercase px-1.5 py-0"
                      >
                        {isReady ? (
                          <span className="flex items-center space-x-1">
                            <CheckCircle2 className="h-2.5 w-2.5" />
                            <span>READY</span>
                          </span>
                        ) : (
                          <span className="flex items-center space-x-1">
                            <XCircle className="h-2.5 w-2.5" />
                            <span>{info.status.toUpperCase()}</span>
                          </span>
                        )}
                      </Badge>
                    </div>
                    <div className="font-mono text-[11px] text-zinc-400 truncate max-w-xl">
                      {info.target_path}
                    </div>
                    <div className="text-[11px] text-zinc-500">{info.description}</div>
                  </div>

                  <div className="font-mono text-xs text-zinc-400">
                    {info.size_mb > 0 ? `${info.size_mb} MB` : "Uncached"}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Confirmation Modal */}
      {confirmTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 animate-fade-in">
          <div className="max-w-md w-full rounded-xl border border-zinc-800 bg-zinc-950 p-6 shadow-2xl space-y-4">
            <div className="flex items-center space-x-3 text-red-400">
              <div className="p-2 rounded-lg bg-red-500/10 border border-red-500/20">
                <AlertTriangle className="h-5 w-5 text-red-400" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-white uppercase font-mono">
                  Confirm Atomic Purge
                </h3>
                <span className="text-xs text-zinc-400 font-mono">Target: {confirmTarget.toUpperCase()}</span>
              </div>
            </div>

            <p className="text-xs text-zinc-300 leading-relaxed">
              {confirmTarget === "all"
                ? "This will factory reset the entire media repository: all models, intermediate caches, source uploads, and generated HLS streams will be permanently destroyed. Any active pipeline will be hard-killed immediately."
                : `Are you sure you want to permanently delete all files in ${confirmTarget.toUpperCase()}? This operation is immediate and irreversible.`}
            </p>

            {confirmTarget === "all" && (
              <div className="space-y-1.5 pt-1">
                <label className="text-[11px] font-mono text-zinc-400">
                  Type <strong className="text-red-400">PURGE ALL</strong> to confirm:
                </label>
                <input
                  type="text"
                  value={confirmationInput}
                  onChange={(e) => setConfirmationInput(e.target.value)}
                  placeholder="PURGE ALL"
                  className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-red-500"
                />
              </div>
            )}

            <div className="flex justify-end space-x-2 pt-3 border-t border-zinc-800">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setConfirmTarget(null);
                  setConfirmationInput("");
                }}
                className="text-xs"
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={handleConfirmPurge}
                disabled={confirmTarget === "all" && confirmationInput !== "PURGE ALL"}
                className="text-xs font-mono"
              >
                Execute Purge
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
