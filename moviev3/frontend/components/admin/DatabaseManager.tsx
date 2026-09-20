"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  FileWarning,
  HardDrive,
  Info,
  Layers,
  RefreshCw,
  Trash2,
  Zap,
} from "lucide-react";
import { apiFetch } from "@/lib/api-client";
import { formatBytes } from "@/lib/formatters";
import type { DatabaseAsset, DatabaseJob, DatabaseStats, OrphanRecord, OrphanScanResult, OrphanWarning } from "@/types/v3";
import { ConfirmationModal } from "@/components/admin/ConfirmationModal";

function orphanReasonLabel(reason: string | null | undefined): { title: string; body: string } {
  if (reason === "published_missing") {
    return {
      title: "Published files missing",
      body: "The finished, playable files for this version are gone from disk, so this title cannot play. The database row points at nothing.",
    };
  }
  if (reason === "staging_missing") {
    return {
      title: "Processing files missing",
      body: "This version was never published and its work-in-progress files are gone from disk, so the job can never finish. The database row points at nothing.",
    };
  }
  return {
    title: "Data missing from disk",
    body: "The files this database record points to are gone from disk.",
  };
}

export function DatabaseManager({
  onDataChanged,
}: {
  onDataChanged?: () => void;
}) {
  const [stats, setStats] = useState<DatabaseStats | null>(null);
  const [jobs, setJobs] = useState<DatabaseJob[]>([]);
  const [assets, setAssets] = useState<DatabaseAsset[]>([]);
  const [orphans, setOrphans] = useState<OrphanRecord[]>([]);
  const [warnings, setWarnings] = useState<OrphanWarning[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{ type: "success" | "error" | "info"; text: string } | null>(null);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [showCleanOrphansConfirm, setShowCleanOrphansConfirm] = useState(false);
  const [cleanTarget, setCleanTarget] = useState<{ id: string; title: string } | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<{ id: string; title: string } | null>(null);

  const fetchAll = useCallback(async () => {
    try {
      setLoading(true);
      const [s, j, a, o] = await Promise.all([
        apiFetch<DatabaseStats>("/api/v3/database/stats"),
        apiFetch<DatabaseJob[]>("/api/v3/database/jobs"),
        apiFetch<DatabaseAsset[]>("/api/v3/database/assets"),
        apiFetch<OrphanScanResult>("/api/v3/database/orphans"),
      ]);
      setStats(s);
      setJobs(j);
      setAssets(a);
      setOrphans(o.orphans || []);
      setWarnings(o.warnings || []);
    } catch (err) {
      setStatusMessage({
        type: "error",
        text: `Failed to fetch database telemetry: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAll();
  }, [fetchAll]);

  const handleAction = async (actionName: string, actionFn: () => Promise<void>) => {
    try {
      setActionLoading(actionName);
      setStatusMessage(null);
      await actionFn();
      await fetchAll();
      onDataChanged?.();
    } catch (err) {
      setStatusMessage({
        type: "error",
        text: `${actionName} failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setActionLoading(null);
    }
  };

  const handleCleanOrphans = (assetId?: string, assetTitle?: string) => {
    const label = assetId && assetTitle ? `Clean Orphan "${assetTitle}"` : "Clean Orphans";
    void handleAction(label, async () => {
      const url = assetId
        ? `/api/v3/database/orphans/clean?asset_id=${encodeURIComponent(assetId)}`
        : "/api/v3/database/orphans/clean";
      const res = await apiFetch<{
        purged_assets_count: number;
        purged_assets: string[];
        purged_versions?: string[];
        purged_jobs_count: number;
        skipped_healthy_assets?: string[];
      }>(url, { method: "POST" });
      const skipped = res.skipped_healthy_assets ?? [];
      setStatusMessage({
        type: "success",
        text:
          `Cleaned ${res.purged_assets_count} broken asset record${res.purged_assets_count === 1 ? "" : "s"} ` +
          `and ${res.purged_jobs_count} job record${res.purged_jobs_count === 1 ? "" : "s"}.` +
          (skipped.length > 0
            ? ` Untouched playable titles: ${skipped.join(", ")}.`
            : " No playable titles were touched."),
      });
    });
  };

  const executeCleanOrphans = () => {
    setShowCleanOrphansConfirm(false);
    handleCleanOrphans();
  };

  const executeCleanSingleOrphan = () => {
    if (!cleanTarget) return;
    const { id, title } = cleanTarget;
    setCleanTarget(null);
    handleCleanOrphans(id, title);
  };

  const handleDeleteJob = (jobId: string, title: string) => {
    void handleAction(`Delete Job ${jobId.slice(0, 8)}`, async () => {
      await apiFetch(`/api/v3/database/jobs/${jobId}`, { method: "DELETE" });
      setStatusMessage({
        type: "success",
        text: `Deleted job record for "${title}" (${jobId.slice(0, 8)}…).`,
      });
    });
  };

  const handleDeleteFailedJobs = () => {
    void handleAction("Clear Failed Jobs", async () => {
      const res = await apiFetch<{ deleted_count: number }>("/api/v3/database/jobs/failed", {
        method: "DELETE",
      });
      setStatusMessage({
        type: "success",
        text: `Cleared ${res.deleted_count} failed/cancelled job records.`,
      });
    });
  };

  const handleResetRunningJobs = () => {
    void handleAction("Stop & Reset Running Jobs", async () => {
      const res = await apiFetch<{ reset_count: number }>("/api/v3/database/jobs/reset-all-running", {
        method: "POST",
      });
      setStatusMessage({
        type: "success",
        text: `Reset ${res.reset_count} active/stuck jobs to FAILED status.`,
      });
    });
  };

  const handlePurgeAsset = (assetId: string, title: string) => {
    setPurgeTarget({ id: assetId, title });
  };

  const executePurgeAsset = () => {
    if (!purgeTarget) return;
    const { id, title } = purgeTarget;
    setPurgeTarget(null);
    void handleAction(`Purge ${title}`, async () => {
      await apiFetch(`/api/v3/database/assets/${id}?delete_disk=true`, {
        method: "DELETE",
      });
      setStatusMessage({
        type: "success",
        text: `Permanently purged asset "${title}" and all associated storage files.`,
      });
    });
  };

  const handleVacuum = () => {
    void handleAction("Vacuum Database", async () => {
      await apiFetch("/api/v3/database/vacuum", { method: "POST" });
      setStatusMessage({
        type: "success",
        text: "SQLite VACUUM complete. All deleted page blocks reclaimed.",
      });
    });
  };

  const handleIntegrityCheck = () => {
    void handleAction("Integrity Check", async () => {
      const res = await apiFetch<{ status: string; details: string[] }>("/api/v3/database/integrity-check", {
        method: "POST",
      });
      setStatusMessage({
        type: res.status === "ok" ? "success" : "error",
        text: `SQLite Integrity Check: ${res.details.join(", ")}`,
      });
    });
  };

  const handleClearLogs = () => {
    void handleAction("Clear Logs", async () => {
      const res = await apiFetch<{ deleted_log_rows: number }>("/api/v3/database/logs", {
        method: "DELETE",
      });
      setStatusMessage({
        type: "success",
        text: `Cleared ${res.deleted_log_rows.toLocaleString()} telemetry log rows.`,
      });
    });
  };

  const handleNuclearReset = () => {
    void handleAction("Nuclear Database Reset", async () => {
      await apiFetch("/api/v3/database/reset?confirm=true", { method: "POST" });
      setShowResetConfirm(false);
      setStatusMessage({
        type: "success",
        text: "Database completely reset to clean initial state. All asset and job records cleared.",
      });
    });
  };

  return (
    <div className="space-y-6">
      {/* Top Banner & Status Alert */}
      {statusMessage && (
        <div
          className={`flex items-start gap-3 rounded border p-4 text-xs ${
            statusMessage.type === "success"
              ? "border-status-completed-border bg-status-completed-bg text-status-completed-light"
              : statusMessage.type === "error"
              ? "border-status-failed-border bg-status-failed-bg text-status-failed-light"
              : "border-status-active-border bg-status-active-bg text-status-active-light"
          }`}
        >
          {statusMessage.type === "success" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          )}
          <div className="flex-1 font-mono">{statusMessage.text}</div>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className="text-text-tertiary hover:text-white"
          >
            ✕
          </button>
        </div>
      )}

      {/* Database Diagnostic HUD */}
      <div className="card-architectural p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-architectural-subtle pb-4">
          <div>
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-status-active-light" />
              <h2 className="text-base font-semibold tracking-display text-white">
                SQLite Master Database Console
              </h2>
            </div>
            <p className="mt-1 font-mono text-xs text-text-tertiary">
              File: {stats?.database_file ?? "cinema/cinema.db"} • Journal: {stats?.sqlite.journal_mode ?? "WAL"} • Foreign Keys: {stats?.sqlite.foreign_keys ? "Enabled" : "Disabled"}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchAll()}
              disabled={loading || !!actionLoading}
              className="flex items-center gap-1.5 rounded border border-architectural-subtle bg-surface px-3 py-1.5 font-mono text-xs text-text-secondary transition-colors hover:border-architectural hover:text-white"
            >
              <RefreshCw className="h-3 w-3" />
              <span>Refresh Metrics</span>
            </button>
          </div>
        </div>

        {/* Live Storage Metrics Grid */}
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-6">
          <div className="rounded border border-architectural-subtle/60 bg-surface/60 p-3">
            <span className="font-mono text-[10px] uppercase text-text-tertiary">Library Storage</span>
            <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-white">
              {stats && stats.library_size_bytes != null ? formatBytes(stats.library_size_bytes) : "—"}
            </div>
            <div className="mt-0.5 font-mono text-[9px] text-text-tertiary">movies on disk</div>
          </div>
          <div className="rounded border border-architectural-subtle/60 bg-surface/60 p-3">
            <span className="font-mono text-[10px] uppercase text-text-tertiary">Database Size</span>
            <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-white">
              {stats ? formatBytes(stats.db_size_bytes) : "—"}
            </div>
            <div className="mt-0.5 font-mono text-[9px] text-text-tertiary">SQLite file only</div>
          </div>
          <div className="rounded border border-architectural-subtle/60 bg-surface/60 p-3">
            <span className="font-mono text-[10px] uppercase text-text-tertiary">WAL Journal</span>
            <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-white">
              {stats ? formatBytes(stats.wal_size_bytes) : "—"}
            </div>
          </div>
          <div className="rounded border border-architectural-subtle/60 bg-surface/60 p-3">
            <span className="font-mono text-[10px] uppercase text-text-tertiary">Assets</span>
            <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-white">
              {stats?.counts.assets ?? "—"}
            </div>
          </div>
          <div className="rounded border border-architectural-subtle/60 bg-surface/60 p-3">
            <span className="font-mono text-[10px] uppercase text-text-tertiary">Total Jobs</span>
            <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-white">
              {stats?.counts.jobs ?? "—"}
            </div>
          </div>
          <div className="rounded border border-architectural-subtle/60 bg-surface/60 p-3">
            <span className="font-mono text-[10px] uppercase text-text-tertiary">Renditions</span>
            <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-white">
              {stats?.counts.video_renditions ?? "—"}
            </div>
          </div>
          <div className="rounded border border-architectural-subtle/60 bg-surface/60 p-3">
            <span className="font-mono text-[10px] uppercase text-text-tertiary">Telemetry Logs</span>
            <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-white">
              {stats?.counts.logs.toLocaleString() ?? "—"}
            </div>
          </div>
        </div>
      </div>

      {/* Section 1: Orphan & Missing Disk File Scanner */}
      <div className="card-architectural p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-architectural-subtle pb-3">
          <div>
            <div className="flex items-center gap-2">
              <FileWarning className="h-4 w-4 text-status-active-light" />
              <h3 className="text-sm font-semibold tracking-display text-white">
                Disk vs. Database Reconciliation
              </h3>
            </div>
            <p className="mt-0.5 max-w-[72ch] text-xs leading-relaxed text-text-secondary">
              “Orphaned” means a database record points at files that no longer exist on disk —
              the movie either can&apos;t play (its finished files are gone) or can never finish
              processing (its work-in-progress files are gone). Titles that still play are
              <span className="text-white"> never flagged and never deleted</span>: after a
              successful publish the pipeline normally reclaims the original upload and the
              temporary work folder, so those being gone is healthy, not broken.
            </p>
          </div>

          {orphans.length > 0 && (
            <button
              type="button"
              onClick={() => setShowCleanOrphansConfirm(true)}
              disabled={!!actionLoading}
              className="flex items-center gap-1.5 rounded border border-status-failed-border bg-status-failed-bg/40 px-3 py-1.5 font-mono text-xs font-medium text-status-failed-light transition-colors hover:bg-status-failed-bg disabled:opacity-50"
            >
              <Trash2 className="h-3 w-3" />
              <span>Purge All {orphans.length} Orphaned Record{orphans.length === 1 ? "" : "s"}</span>
            </button>
          )}
        </div>

        <div className="mt-4">
          {orphans.length === 0 ? (
            <div className="flex items-center gap-2 rounded border border-architectural-subtle/40 bg-surface/40 p-4 font-mono text-xs text-text-tertiary">
              <CheckCircle2 className="h-4 w-4 text-status-completed-light" />
              <span>Every database record points at files that exist on disk. Zero orphans detected.</span>
            </div>
          ) : (
            <div className="space-y-2">
              {orphans.map((o) => {
                const reason = orphanReasonLabel(o.reason);
                return (
                <div
                  key={o.version_id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded border border-status-failed-border/50 bg-status-failed-bg/20 p-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-xs text-white">{o.asset_title}</span>
                      <span className="rounded bg-status-failed-bg px-1.5 py-0.2 font-mono text-[9px] font-semibold text-status-failed-light uppercase">
                        {reason.title}
                      </span>
                    </div>
                    <p className="mt-1 max-w-[72ch] text-[11px] leading-relaxed text-text-secondary">
                      {reason.body}
                    </p>
                    <div className="mt-1 space-y-0.5 font-mono text-[10px] text-text-tertiary">
                      {o.missing_paths.map((p, idx) => (
                        <div key={idx} className="break-all">
                          <span className="text-status-failed-light uppercase">{p.type}:</span> {p.path}
                        </div>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCleanTarget({ id: o.asset_id, title: o.asset_title })}
                    disabled={!!actionLoading}
                    className="flex items-center gap-1 rounded border border-architectural-subtle bg-surface px-2.5 py-1 font-mono text-xs text-text-secondary transition-colors hover:border-status-failed-border hover:text-status-failed-light disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>Clean Record</span>
                  </button>
                </div>
                );
              })}
            </div>
          )}

          {warnings.length > 0 && (
            <div className="mt-3 space-y-2">
              {warnings.map((w) => (
                <div
                  key={`${w.asset_id}-${w.version_id}-${w.type}`}
                  className="flex items-start gap-2 rounded border border-architectural-subtle/40 bg-surface/40 p-3"
                >
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-text-tertiary" />
                  <div className="min-w-0">
                    <span className="font-mono text-[11px] text-text-secondary">
                      {w.asset_title}: original upload file reclaimed after publishing.
                    </span>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-text-tertiary">{w.detail}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Section 2: Jobs Registry & Control Table */}
      <div className="card-architectural p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-architectural-subtle pb-3">
          <div>
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-text-secondary" />
              <h3 className="text-sm font-semibold tracking-display text-white">
                Job Registry ({jobs.length})
              </h3>
            </div>
            <p className="mt-0.5 text-xs text-text-secondary">
              All pipeline executions stored in SQLite `processing_jobs`.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleResetRunningJobs}
              disabled={!!actionLoading || !jobs.some((j) => j.status === "RUNNING")}
              className="flex items-center gap-1.5 rounded border border-status-active-border/50 bg-status-active-bg/30 px-3 py-1.5 font-mono text-xs text-status-active-light transition-colors hover:bg-status-active-bg"
              title="Force-stops stuck running jobs"
            >
              <Zap className="h-3 w-3" />
              <span>Reset Stuck Jobs</span>
            </button>
            <button
              type="button"
              onClick={handleDeleteFailedJobs}
              disabled={!!actionLoading || !jobs.some((j) => j.status === "FAILED" || j.status === "CANCELLED")}
              className="flex items-center gap-1.5 rounded border border-architectural-subtle bg-surface px-3 py-1.5 font-mono text-xs text-text-secondary transition-colors hover:border-architectural hover:text-white"
            >
              <Trash2 className="h-3 w-3" />
              <span>Clear Failed</span>
            </button>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          {jobs.length === 0 ? (
            <div className="p-4 text-center font-mono text-xs text-text-tertiary">
              No jobs registered in database.
            </div>
          ) : (
            <table className="w-full text-left font-mono text-xs">
              <thead>
                <tr className="border-b border-architectural-subtle text-text-tertiary">
                  <th className="pb-2 font-medium">JOB ID</th>
                  <th className="pb-2 font-medium">TITLE</th>
                  <th className="pb-2 font-medium">STAGE</th>
                  <th className="pb-2 font-medium">STATUS</th>
                  <th className="pb-2 font-medium">PROGRESS</th>
                  <th className="pb-2 text-right font-medium">ACTIONS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-architectural-subtle/40">
                {jobs.map((j) => (
                  <tr key={j.id} className="hover:bg-surface/50">
                    <td className="py-2.5 text-text-secondary">{j.id.slice(0, 8)}…</td>
                    <td className="py-2.5 font-sans font-medium text-white">{j.asset_title}</td>
                    <td className="py-2.5 text-text-tertiary">{j.current_stage}</td>
                    <td className="py-2.5">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase ${
                          j.status === "COMPLETED"
                            ? "border border-status-completed-border bg-status-completed-bg text-status-completed-light"
                            : j.status === "RUNNING"
                            ? "border border-status-active-border bg-status-active-bg text-status-active-light"
                            : j.status === "FAILED"
                            ? "border border-status-failed-border bg-status-failed-bg text-status-failed-light"
                            : "border border-architectural-subtle bg-surface text-text-secondary"
                        }`}
                      >
                        {j.status}
                      </span>
                    </td>
                    <td className="py-2.5 tabular-nums text-text-secondary">
                      {(j.progress_percent ?? 0).toFixed(1)}%
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => handleDeleteJob(j.id, j.asset_title)}
                        disabled={!!actionLoading}
                        className="rounded border border-architectural-subtle/50 px-2 py-1 text-[10px] text-text-tertiary hover:border-status-failed-border hover:text-status-failed-light"
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Section 3: Asset Registry Table */}
      <div className="card-architectural p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-architectural-subtle pb-3">
          <div>
            <div className="flex items-center gap-2">
              <HardDrive className="h-4 w-4 text-text-secondary" />
              <h3 className="text-sm font-semibold tracking-display text-white">
                Asset Records ({assets.length})
              </h3>
            </div>
            <p className="mt-0.5 text-xs text-text-secondary">
              Master film assets registered in `assets` and `asset_versions`.
            </p>
          </div>
        </div>

        <div className="mt-4 space-y-3">
          {assets.length === 0 ? (
            <div className="p-4 text-center font-mono text-xs text-text-tertiary">
              No assets in database.
            </div>
          ) : (
            assets.map((a) => (
              <div
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-4 rounded border border-architectural-subtle bg-surface p-4"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-sans text-sm font-semibold text-white">{a.title}</span>
                    <span className="rounded border border-architectural-subtle bg-obsidian px-1.5 py-0.2 font-mono text-[9px] uppercase text-text-tertiary">
                      {a.state}
                    </span>
                    {a.versions.length > 0 && a.versions.every((v) => v.healthy ?? v.published_exists) && (
                      <span className="rounded border border-status-completed-border bg-status-completed-bg px-1.5 py-0.2 font-mono text-[9px] uppercase text-status-completed-light">
                        Plays OK
                      </span>
                    )}
                  </div>
                  <div className="mt-1 font-mono text-xs text-text-tertiary">
                    ID: {a.id} • Versions: {a.versions.length} • Size on Disk: {formatBytes(a.estimated_size_bytes)}
                  </div>
                  {(a.published_bytes != null || a.extras_bytes != null || a.staging_area_bytes != null) && (
                    <div className="mt-0.5 font-mono text-[10px] text-text-tertiary">
                      Published: {formatBytes(a.published_bytes ?? 0)}
                      {" • "}Artwork & extras: {formatBytes(a.extras_bytes ?? 0)}
                      {(a.staging_area_bytes ?? 0) > 0 && (
                        <span>{" • "}Upload staging: {formatBytes(a.staging_area_bytes ?? 0)}</span>
                      )}
                    </div>
                  )}
                  {a.versions.some((v) => v.source_size_bytes != null && v.source_size_bytes > 0 && !v.source_exists) && (
                    <div className="mt-0.5 font-mono text-[10px] text-text-tertiary">
                      Original upload ({formatBytes(Math.max(...a.versions.map((v) => v.source_size_bytes ?? 0)))}) reclaimed after publishing — normal.
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => handlePurgeAsset(a.id, a.title)}
                  disabled={!!actionLoading}
                  className="flex items-center gap-1.5 rounded border border-status-failed-border/60 bg-status-failed-bg/30 px-3 py-1.5 font-mono text-xs text-status-failed-light transition-colors hover:bg-status-failed-bg"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Purge Asset & Files</span>
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Section 4: SQLite Database Maintenance Suite */}
      <div className="card-architectural p-5">
        <div className="border-b border-architectural-subtle pb-3">
          <h3 className="text-sm font-semibold tracking-display text-white">
            SQLite Maintenance & Storage Optimization
          </h3>
          <p className="mt-0.5 text-xs text-text-secondary">
            Low-level SQLite database operations and log truncation.
          </p>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded border border-architectural-subtle bg-surface p-4 flex flex-col justify-between">
            <div>
              <div className="font-semibold text-xs text-white">Reclaim Space (VACUUM)</div>
              <p className="mt-1 text-[11px] text-text-secondary">
                Rebuilds database file, defragmenting pages and shrinking `cinema.db` on disk.
              </p>
            </div>
            <button
              type="button"
              onClick={handleVacuum}
              disabled={!!actionLoading}
              className="mt-4 rounded border border-architectural-subtle bg-obsidian py-1.5 font-mono text-xs text-text-secondary transition-colors hover:border-architectural hover:text-white"
            >
              Run VACUUM
            </button>
          </div>

          <div className="rounded border border-architectural-subtle bg-surface p-4 flex flex-col justify-between">
            <div>
              <div className="font-semibold text-xs text-white">Integrity Verification</div>
              <p className="mt-1 text-[11px] text-text-secondary">
                Executes `PRAGMA integrity_check` to verify B-trees, index consistency, and corruption.
              </p>
            </div>
            <button
              type="button"
              onClick={handleIntegrityCheck}
              disabled={!!actionLoading}
              className="mt-4 rounded border border-architectural-subtle bg-obsidian py-1.5 font-mono text-xs text-text-secondary transition-colors hover:border-architectural hover:text-white"
            >
              Check Integrity
            </button>
          </div>

          <div className="rounded border border-architectural-subtle bg-surface p-4 flex flex-col justify-between">
            <div>
              <div className="font-semibold text-xs text-white">Truncate Logs</div>
              <p className="mt-1 text-[11px] text-text-secondary">
                Deletes all {stats?.counts.logs.toLocaleString() ?? "0"} historical telemetry lines from `job_logs`.
              </p>
            </div>
            <button
              type="button"
              onClick={handleClearLogs}
              disabled={!!actionLoading}
              className="mt-4 rounded border border-architectural-subtle bg-obsidian py-1.5 font-mono text-xs text-text-secondary transition-colors hover:border-architectural hover:text-white"
            >
              Clear Logs Table
            </button>
          </div>

          <div className="rounded border border-status-failed-border/40 bg-status-failed-bg/20 p-4 flex flex-col justify-between">
            <div>
              <div className="font-semibold text-xs text-status-failed-light">Nuclear Database Reset</div>
              <p className="mt-1 text-[11px] text-text-secondary">
                Clears all assets, versions, jobs, and stages while preserving schema.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowResetConfirm(true)}
              className="mt-4 rounded border border-status-failed-border bg-status-failed-bg py-1.5 font-mono text-xs font-semibold text-status-failed-light transition-colors hover:bg-status-failed/30"
            >
              Reset Database
            </button>
          </div>
        </div>
      </div>

      {/* CUSTOM STUDIO-GRADE CONFIRMATION MODALS */}
      <ConfirmationModal
        isOpen={showCleanOrphansConfirm}
        title={`Clean ${orphans.length} Orphaned Record${orphans.length === 1 ? "" : "s"}`}
        description="This removes only the broken database rows listed above — records whose playable or processing files are genuinely gone from disk. Titles that still play are never flagged and are never touched by this cleanup."
        details={orphans.map((o) => `${o.asset_title} (v${o.version_number})`).join("\n") || undefined}
        confirmLabel="Clean Broken Records"
        variant="danger"
        isLoading={!!actionLoading}
        onConfirm={executeCleanOrphans}
        onCancel={() => setShowCleanOrphansConfirm(false)}
      />

      <ConfirmationModal
        isOpen={!!cleanTarget}
        title={`Clean Orphan Record: ${cleanTarget?.title ?? ""}`}
        description={`Remove the broken "${cleanTarget?.title}" database record whose files are gone from disk? Only stale database rows are deleted — playable titles are never affected, and no movie files are touched because the files are already gone.`}
        details={cleanTarget ? `Asset ID: ${cleanTarget.id}` : undefined}
        confirmLabel="Clean Record"
        variant="danger"
        isLoading={!!actionLoading}
        onConfirm={executeCleanSingleOrphan}
        onCancel={() => setCleanTarget(null)}
      />

      <ConfirmationModal
        isOpen={!!purgeTarget}
        title={`Purge Asset: ${purgeTarget?.title ?? ""}`}
        description={`Are you sure you want to permanently delete "${purgeTarget?.title}"? All multi-bitrate HLS/DASH renditions, audio stems, thumbnails, and SQLite database entries will be erased from disk.`}
        details={purgeTarget ? `Asset ID: ${purgeTarget.id}` : undefined}
        confirmLabel="Permanently Delete"
        variant="danger"
        isLoading={!!actionLoading}
        onConfirm={executePurgeAsset}
        onCancel={() => setPurgeTarget(null)}
      />

      <ConfirmationModal
        isOpen={showResetConfirm}
        title="Nuclear Database Reset"
        description="This will completely wipe all assets, versions, jobs, stages, and logs from the SQLite database. All database entries will be erased while preserving the database schema. This action is irreversible."
        confirmLabel="Wipe & Reset Database"
        variant="danger"
        isLoading={!!actionLoading}
        onConfirm={handleNuclearReset}
        onCancel={() => setShowResetConfirm(false)}
      />
    </div>
  );
}
