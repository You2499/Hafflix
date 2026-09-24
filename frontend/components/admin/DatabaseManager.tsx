"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Trash2,
  X,
} from "lucide-react";
import { apiFetch } from "@/lib/api-client";
import { formatBytes } from "@/lib/formatters";
import type { DatabaseAsset, DatabaseJob, DatabaseStats, OrphanRecord, OrphanScanResult, OrphanWarning } from "@/types/v3";
import { ConfirmationModal } from "@/components/admin/ConfirmationModal";
import { SkeletonTable } from "@/components/primitives/Skeleton";

function orphanReasonLabel(reason: string | null | undefined): { title: string; body: string } {
  if (reason === "published_missing") {
    return {
      title: "Finished files gone",
      body: "Finished files are gone. Cannot play.",
    };
  }
  if (reason === "staging_missing") {
    return {
      title: "Work files gone",
      body: "Work files are gone. Cannot finish.",
    };
  }
  return {
    title: "Files gone",
    body: "The files this record points to are gone.",
  };
}

function StatusPill({ status }: { status: string }) {
  const normalized = status.toUpperCase();
  const cls =
    normalized === "COMPLETED"
      ? "bg-[#33D17A]/10 text-[#33D17A]"
      : normalized === "RUNNING"
        ? "bg-white/10 text-white"
        : normalized === "FAILED" || normalized === "CANCELLED"
          ? "bg-[#FF4D4D]/10 text-[#FF5C5C]"
          : "bg-[#222222] text-[#888888]";
  const label =
    normalized === "COMPLETED"
      ? "Done"
      : normalized === "RUNNING"
        ? "Running"
        : normalized === "FAILED"
          ? "Failed"
          : normalized === "CANCELLED"
            ? "Cancelled"
            : normalized === "QUEUED"
              ? "Queued"
              : status;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 font-sans text-[11px] font-semibold uppercase ${cls}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {label}
    </span>
  );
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
    } catch {
      setStatusMessage({
        type: "error",
        text: "Couldn’t load database. Try again.",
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
    const label = assetId && assetTitle ? `Clean "${assetTitle}"` : "Clean records";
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
      setStatusMessage({
        type: "success",
        text: `Cleaned ${res.purged_assets_count} ${res.purged_assets_count === 1 ? "title" : "titles"} and ${res.purged_jobs_count} ${res.purged_jobs_count === 1 ? "job" : "jobs"}.`,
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
    void handleAction(`Delete job ${jobId.slice(0, 8)}`, async () => {
      await apiFetch(`/api/v3/database/jobs/${jobId}`, { method: "DELETE" });
      setStatusMessage({
        type: "success",
        text: `Deleted job for "${title}".`,
      });
    });
  };

  const handleDeleteFailedJobs = () => {
    void handleAction("Clear failed jobs", async () => {
      const res = await apiFetch<{ deleted_count: number }>("/api/v3/database/jobs/failed", {
        method: "DELETE",
      });
      setStatusMessage({
        type: "success",
        text: `Cleared ${res.deleted_count} failed jobs.`,
      });
    });
  };

  const handleResetRunningJobs = () => {
    void handleAction("Reset stuck jobs", async () => {
      const res = await apiFetch<{ reset_count: number }>("/api/v3/database/jobs/reset-all-running", {
        method: "POST",
      });
      setStatusMessage({
        type: "success",
        text: `Reset ${res.reset_count} stuck jobs.`,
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
    void handleAction(`Delete "${title}"`, async () => {
      await apiFetch(`/api/v3/database/assets/${id}?delete_disk=true`, {
        method: "DELETE",
      });
      setStatusMessage({
        type: "success",
        text: `Deleted "${title}".`,
      });
    });
  };

  const handleVacuum = () => {
    void handleAction("Vacuum", async () => {
      await apiFetch("/api/v3/database/vacuum", { method: "POST" });
      setStatusMessage({
        type: "success",
        text: "Vacuum done.",
      });
    });
  };

  const handleIntegrityCheck = () => {
    void handleAction("Integrity check", async () => {
      const res = await apiFetch<{ status: string; details: string[] }>("/api/v3/database/integrity-check", {
        method: "POST",
      });
      setStatusMessage({
        type: res.status === "ok" ? "success" : "error",
        text: `Integrity: ${res.details.join(", ")}.`,
      });
    });
  };

  const handleClearLogs = () => {
    void handleAction("Clear logs", async () => {
      await apiFetch<{ deleted_log_rows: number }>("/api/v3/database/logs", {
        method: "DELETE",
      });
      setStatusMessage({
        type: "success",
        text: "Cleared logs.",
      });
    });
  };

  const handleReset = () => {
    void handleAction("Reset database", async () => {
      await apiFetch("/api/v3/database/reset?confirm=true", { method: "POST" });
      setShowResetConfirm(false);
      setStatusMessage({
        type: "success",
        text: "Database reset.",
      });
    });
  };

  const statCards = [
    { label: "Storage", value: stats?.library_size_bytes != null ? formatBytes(stats.library_size_bytes) : "—", sub: "titles on disk" },
    { label: "Database", value: stats ? formatBytes(stats.db_size_bytes) : "—", sub: "file size" },
    { label: "Journal", value: stats ? formatBytes(stats.wal_size_bytes) : "—", sub: "wal" },
    { label: "Titles", value: stats?.counts.assets != null ? String(stats.counts.assets) : "—", sub: "assets" },
    { label: "Jobs", value: stats?.counts.jobs != null ? String(stats.counts.jobs) : "—", sub: "records" },
    { label: "Versions", value: stats?.counts.video_renditions != null ? String(stats.counts.video_renditions) : "—", sub: "renditions" },
    { label: "Logs", value: stats?.counts.logs != null ? stats.counts.logs.toLocaleString() : "—", sub: "rows" },
  ];

  return (
    <div className="space-y-6 font-sans">
      {statusMessage && (
        <div
          role="status"
          className={`flex items-start gap-3 rounded-xl border p-4 font-sans text-[13px] ${
            statusMessage.type === "success"
              ? "border-[#33D17A]/35 bg-[#33D17A]/10 text-white"
              : statusMessage.type === "error"
              ? "border-[#FF4D4D]/40 bg-[#FF4D4D]/10 text-white"
              : "border-[#222222] bg-[#181818] text-[#A8A8A8]"
          }`}
        >
          {statusMessage.type === "success" ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#33D17A]" />
          ) : (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#FF5C5C]" />
          )}
          <div className="flex-1">{statusMessage.text}</div>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            aria-label="Dismiss"
            className="sr-focusable rounded p-1 text-[#888888] transition-colors duration-150 ease-out hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <div className="rounded-xl border border-[#222222] bg-[#181818] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-sans text-caption-uppercase uppercase text-[#888888]">
              Storage
            </p>
            <p className="tnum mt-1 font-sans text-[11px] text-[#888888]">
              {stats?.database_file ?? "cinema.db"} · {stats?.sqlite.journal_mode ?? "WAL"} · Foreign keys {stats?.sqlite.foreign_keys ? "on" : "off"}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void fetchAll()}
            disabled={loading || !!actionLoading}
            className="sr-focusable flex h-9 items-center rounded-md border border-[#333333] bg-[#222222] px-3 font-sans text-[13px] font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A] disabled:opacity-40"
          >
            <span>{loading ? "Loading…" : "Refresh"}</span>
          </button>
        </div>

        {loading ? (
          <div role="status" aria-busy="true" aria-label="Loading storage" className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
            <p className="sr-only">Loading…</p>
            {Array.from({ length: 7 }).map((_, i) => (
              <div key={i} aria-hidden="true" className="h-[84px] rounded-md border border-[#222222] bg-[#222222]" />
            ))}
          </div>
        ) : (
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
          {statCards.map((c) => (
            <div key={c.label} className="rounded-md border border-[#222222] bg-[#0F0F0F] p-4">
              <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.08em] text-[#888888]">{c.label}</p>
              <p className="tnum mt-1 font-sans text-[16px] font-semibold text-white">{c.value}</p>
              <p className="mt-0.5 font-sans text-[10px] text-[#666666]">{c.sub}</p>
            </div>
          ))}
        </div>
        )}
      </div>

      <div className="rounded-xl border border-[#222222] bg-[#181818] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-sans text-[15px] font-semibold text-white">
              Missing files
            </h3>
            <p className="mt-0.5 max-w-[72ch] font-sans text-xs leading-relaxed text-[#A8A8A8]">
              A record is broken when its files are gone. Playable titles are never listed here.
            </p>
          </div>
          {orphans.length > 0 && (
            <button
              type="button"
              onClick={() => setShowCleanOrphansConfirm(true)}
              disabled={!!actionLoading}
              className="sr-focusable flex h-9 items-center gap-1.5 rounded-md border border-[#FF4D4D]/40 px-3 font-sans text-[13px] font-medium text-[#FF5C5C] transition-colors duration-150 ease-out hover:bg-[#FF4D4D]/10 disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Clean {orphans.length} {orphans.length === 1 ? "record" : "records"}</span>
            </button>
          )}
        </div>

        <div className="mt-4">
          {loading ? (
            <div role="status" aria-busy="true" aria-label="Loading records" className="h-11 rounded-md bg-[#222222]">
              <p className="sr-only">Loading…</p>
            </div>
          ) : orphans.length === 0 ? (
            <div className="flex h-11 items-center gap-2 rounded-md border border-[#222222] bg-[#0F0F0F] px-4 font-sans text-[13px] text-[#A8A8A8]">
              <span className="h-2 w-2 rounded-full bg-[#33D17A]" />
              <span>No broken records.</span>
            </div>
          ) : (
            <div className="space-y-2">
              {orphans.map((o) => {
                const reason = orphanReasonLabel(o.reason);
                return (
                <div
                  key={o.version_id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#FF4D4D]/40 bg-[#FF4D4D]/5 p-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-sans text-xs font-semibold text-white">{o.asset_title}</span>
                      <span className="rounded bg-[#FF4D4D]/10 px-1.5 py-0.5 font-sans text-[10px] font-semibold uppercase text-[#FF5C5C]">
                        {reason.title}
                      </span>
                    </div>
                    <p className="mt-1 font-sans text-[11px] text-[#A8A8A8]">
                      {reason.body}
                    </p>
                    <div className="terminal mt-1 space-y-0.5 text-[10px] text-[#888888]">
                      {o.missing_paths.map((p, idx) => (
                        <div key={idx} className="break-all">
                          <span className="uppercase">{p.type}:</span> {p.path}
                        </div>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCleanTarget({ id: o.asset_id, title: o.asset_title })}
                    disabled={!!actionLoading}
                    className="sr-focusable flex h-8 items-center gap-1 rounded-md border border-[#333333] bg-[#222222] px-2.5 font-sans text-xs text-[#A8A8A8] transition-colors duration-150 ease-out hover:text-white disabled:opacity-40"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>Clean</span>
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
                  className="rounded-md border border-[#222222] bg-[#0F0F0F] p-3"
                >
                  <span className="font-sans text-[11px] text-[#A8A8A8]">
                    {w.asset_title}: upload removed after publish. Normal.
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-[#222222] bg-[#181818] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-sans text-[15px] font-semibold text-white">
            Jobs ({jobs.length})
          </h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleResetRunningJobs}
              disabled={!!actionLoading || !jobs.some((j) => j.status === "RUNNING")}
              className="sr-focusable flex h-9 items-center rounded-md border border-[#333333] bg-[#222222] px-3 font-sans text-[13px] font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A] disabled:opacity-40"
            >
              <span>Reset stuck</span>
            </button>
            <button
              type="button"
              onClick={handleDeleteFailedJobs}
              disabled={!!actionLoading || !jobs.some((j) => j.status === "FAILED" || j.status === "CANCELLED")}
              className="sr-focusable flex h-9 items-center rounded-md border border-[#333333] bg-[#222222] px-3 font-sans text-[13px] font-medium text-[#A8A8A8] transition-colors duration-150 ease-out hover:text-white disabled:opacity-40"
            >
              <span>Clear failed</span>
            </button>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          {loading ? (
            <SkeletonTable rows={5} label="Loading jobs" />
          ) : jobs.length === 0 ? (
            <div className="p-4 text-center font-sans text-xs text-[#888888]">
              No jobs.
            </div>
          ) : (
            <table className="w-full min-w-[720px] text-left font-sans text-[13px]">
              <thead>
                <tr className="h-9 border-b border-[#222222] font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
                  <th className="px-4 font-medium">ID</th>
                  <th className="px-4 font-medium">Title</th>
                  <th className="px-4 font-medium">Stage</th>
                  <th className="px-4 font-medium">Status</th>
                  <th className="px-4 font-medium">Progress</th>
                  <th className="px-4 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id} className="h-11 border-b border-[#1A1A1A] transition-colors duration-150 ease-out last:border-0 hover:bg-[#222222]/40">
                    <td className="terminal px-4 text-xs text-[#A8A8A8]">{j.id.slice(0, 8)}…</td>
                    <td className="px-4 font-sans text-[13px] font-medium text-white">{j.asset_title}</td>
                    <td className="tnum px-4 font-sans text-xs text-[#A8A8A8]">{j.current_stage}</td>
                    <td className="px-4">
                      <StatusPill status={j.status} />
                    </td>
                    <td className="px-4">
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 w-20 overflow-hidden rounded bg-[#222222]">
                          <div
                            className="h-full origin-left bg-white transition-transform duration-150 ease-linear"
                            style={{ transform: `scaleX(${Math.min(100, Math.max(0, j.progress_percent ?? 0)) / 100})` }}
                          />
                        </div>
                        <span className="tnum font-sans text-[11px] text-[#A8A8A8]">
                          {(j.progress_percent ?? 0).toFixed(0)}%
                        </span>
                      </div>
                    </td>
                    <td className="px-4 text-right">
                      <button
                        type="button"
                        onClick={() => handleDeleteJob(j.id, j.asset_title)}
                        disabled={!!actionLoading}
                        className="sr-focusable rounded-md px-2 py-1 font-sans text-[11px] text-[#888888] transition-colors duration-150 ease-out hover:bg-[#FF4D4D]/10 hover:text-[#FF5C5C] disabled:opacity-40"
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

      <div className="rounded-xl border border-[#222222] bg-[#181818] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-sans text-[15px] font-semibold text-white">
            Titles ({assets.length})
          </h3>
        </div>

        <div className="mt-4 overflow-x-auto">
          {loading ? (
            <SkeletonTable rows={4} label="Loading titles" />
          ) : assets.length === 0 ? (
            <div className="p-4 text-center font-sans text-xs text-[#888888]">
              No titles.
            </div>
          ) : (
            <table className="w-full min-w-[760px] text-left font-sans text-[13px]">
              <thead>
                <tr className="h-9 border-b border-[#222222] font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
                  <th className="px-4 font-medium">Title</th>
                  <th className="px-4 font-medium">State</th>
                  <th className="px-4 font-medium">Versions</th>
                  <th className="px-4 font-medium">Storage</th>
                  <th className="px-4 font-medium">Size</th>
                  <th className="px-4 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {assets.map((a) => (
                  <tr key={a.id} className="h-14 border-b border-[#1A1A1A] transition-colors duration-150 ease-out last:border-0 hover:bg-[#222222]/40">
                    <td className="px-4">
                      <p className="font-sans text-[13px] font-medium text-white">{a.title}</p>
                      <p className="terminal text-[10px] text-[#888888]">{a.id.slice(0, 8)}…</p>
                    </td>
                    <td className="px-4">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded bg-[#222222] px-1.5 py-0.5 font-sans text-[10px] font-semibold uppercase text-[#A8A8A8]">
                          {a.state}
                        </span>
                        {a.versions.length > 0 && a.versions.every((v) => v.healthy ?? v.published_exists) && (
                          <span className="rounded bg-[#33D17A]/10 px-1.5 py-0.5 font-sans text-[10px] font-semibold uppercase text-[#33D17A]">
                            OK
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="tnum px-4 font-sans text-xs text-[#A8A8A8]">{a.versions.length}</td>
                    <td className="tnum px-4 font-sans text-[11px] leading-relaxed text-[#888888]">
                      {formatBytes(a.published_bytes ?? 0)} · {formatBytes(a.extras_bytes ?? 0)}
                      {(a.staging_area_bytes ?? 0) > 0 && (
                        <span> · {formatBytes(a.staging_area_bytes ?? 0)}</span>
                      )}
                    </td>
                    <td className="tnum px-4 font-sans text-xs text-[#A8A8A8]">{formatBytes(a.estimated_size_bytes)}</td>
                    <td className="px-4 text-right">
                      <button
                        type="button"
                        onClick={() => handlePurgeAsset(a.id, a.title)}
                        disabled={!!actionLoading}
                        className="sr-focusable h-8 rounded-md border border-[#FF4D4D]/40 px-2.5 font-sans text-xs font-medium text-[#FF5C5C] transition-colors duration-150 ease-out hover:bg-[#FF4D4D]/10 disabled:opacity-40"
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

      <div className="rounded-xl border border-[#FF4D4D]/40 bg-[#181818] p-5">
        <h3 className="font-sans text-[15px] font-semibold text-white">
          Maintenance
        </h3>
        <p className="mt-0.5 font-sans text-xs text-[#A8A8A8]">
          Low-level SQLite ops. Irreversible actions ask first.
        </p>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex flex-col justify-between rounded-md border border-[#222222] bg-[#0F0F0F] p-4">
            <div>
              <p className="font-sans text-xs font-semibold text-white">Vacuum</p>
              <p className="mt-1 font-sans text-[11px] text-[#A8A8A8]">
                Reclaim space.
              </p>
            </div>
            <button
              type="button"
              onClick={handleVacuum}
              disabled={!!actionLoading}
              className="sr-focusable mt-4 h-9 w-full rounded-md border border-[#333333] bg-[#222222] font-sans text-[13px] font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A] disabled:opacity-40"
            >
              Run
            </button>
          </div>

          <div className="flex flex-col justify-between rounded-md border border-[#222222] bg-[#0F0F0F] p-4">
            <div>
              <p className="font-sans text-xs font-semibold text-white">Integrity</p>
              <p className="mt-1 font-sans text-[11px] text-[#A8A8A8]">
                Check for corruption.
              </p>
            </div>
            <button
              type="button"
              onClick={handleIntegrityCheck}
              disabled={!!actionLoading}
              className="sr-focusable mt-4 h-9 w-full rounded-md border border-[#333333] bg-[#222222] font-sans text-[13px] font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A] disabled:opacity-40"
            >
              Check
            </button>
          </div>

          <div className="flex flex-col justify-between rounded-md border border-[#222222] bg-[#0F0F0F] p-4">
            <div>
              <p className="font-sans text-xs font-semibold text-white">Logs</p>
              <p className="mt-1 font-sans text-[11px] text-[#A8A8A8]">
                Delete log history.
              </p>
            </div>
            <button
              type="button"
              onClick={handleClearLogs}
              disabled={!!actionLoading}
              className="sr-focusable mt-4 h-9 w-full rounded-md border border-[#333333] bg-[#222222] font-sans text-[13px] font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A] disabled:opacity-40"
            >
              Clear
            </button>
          </div>

          <div className="flex flex-col justify-between rounded-md border border-[#222222] bg-[#0F0F0F] p-4">
            <div>
              <p className="font-sans text-xs font-semibold text-white">Reset database</p>
              <p className="mt-1 font-sans text-[11px] text-[#A8A8A8]">
                Delete all titles and jobs.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowResetConfirm(true)}
              className="sr-focusable mt-4 h-9 w-full rounded-md bg-[#FF4D4D] font-sans text-[13px] font-semibold text-white transition-colors duration-150 ease-out hover:bg-[#D43D3D]"
            >
              Reset…
            </button>
          </div>
        </div>
      </div>

      <ConfirmationModal
        isOpen={showCleanOrphansConfirm}
        title={`Clean ${orphans.length} ${orphans.length === 1 ? "record" : "records"}?`}
        description="Removes broken records only. Playable titles are not touched."
        details={orphans.map((o) => `${o.asset_title} (v${o.version_number})`).join("\n") || undefined}
        confirmLabel="Clean"
        variant="danger"
        isLoading={!!actionLoading}
        onConfirm={executeCleanOrphans}
        onCancel={() => setShowCleanOrphansConfirm(false)}
      />

      <ConfirmationModal
        isOpen={!!cleanTarget}
        title="Clean record?"
        description={`Remove the broken "${cleanTarget?.title}" record? Playable titles are not touched.`}
        details={cleanTarget ? `Asset ID: ${cleanTarget.id}` : undefined}
        confirmLabel="Clean"
        variant="danger"
        isLoading={!!actionLoading}
        onConfirm={executeCleanSingleOrphan}
        onCancel={() => setCleanTarget(null)}
      />

      <ConfirmationModal
        isOpen={!!purgeTarget}
        title={purgeTarget ? `Delete "${purgeTarget.title}"?` : "Delete title?"}
        description={purgeTarget ? `Deletes all files and records for "${purgeTarget.title}".` : "Deletes all files and records."}
        details={purgeTarget ? `Asset ID: ${purgeTarget.id}` : undefined}
        confirmLabel="Delete"
        variant="danger"
        isLoading={!!actionLoading}
        onConfirm={executePurgeAsset}
        onCancel={() => setPurgeTarget(null)}
      />

      <ConfirmationModal
        isOpen={showResetConfirm}
        title="Reset database?"
        description="Deletes all titles, jobs, and logs. Cannot be undone."
        confirmLabel="Reset"
        variant="danger"
        isLoading={!!actionLoading}
        onConfirm={handleReset}
        onCancel={() => setShowResetConfirm(false)}
      />
    </div>
  );
}
