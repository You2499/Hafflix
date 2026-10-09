"use client";

import React from "react";
import { RefreshCw } from "lucide-react";

export interface UsersOverviewData {
  counts: {
    total: number;
    active: number;
    disabled: number;
    admins: number;
    viewers: number;
    active24h: number;
    active7d: number;
    dormant30d: number;
    new7d: number;
  };
  watchTotals: {
    completed: number;
    queued: number;
    resuming: number;
    sessionsActive: number;
  };
  orphans: number;
  topTitles: Array<{ assetId: string; title: string; completions: number; queued: number }>;
}

interface Props {
  data: UsersOverviewData | null | undefined;
  isLoading: boolean;
  onRefresh: () => void;
}

function Tile({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string;
  sub: string;
  accent?: string;
}) {
  return (
    <div className="rounded-[8px] border border-[#222222] bg-[#0F0F0F] p-3.5">
      <p
        className={`font-sans text-[10px] font-semibold uppercase tracking-[0.08em] ${
          accent ?? "text-[#888888]"
        }`}
      >
        {label}
      </p>
      <p className="tnum mt-1 font-sans text-[17px] font-bold text-white">{value}</p>
      <p className="mt-0.5 font-sans text-[10px] text-[#666666]">{sub}</p>
    </div>
  );
}

export function UserOverviewHero({ data, isLoading, onRefresh }: Props) {
  const c = data?.counts;
  const w = data?.watchTotals;
  const total = Math.max(1, c?.total ?? 1);
  const activePct = ((c?.active ?? 0) / total) * 100;
  const disabledPct = ((c?.disabled ?? 0) / total) * 100;
  const dormantPct = Math.max(0, 100 - activePct - disabledPct > 0 ? ((c?.dormant30d ?? 0) / total) * 100 : 0);

  return (
    <div className="rounded-[14px] border border-[#222222] bg-[#181818] p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
            Users Overview
          </p>
          <p className="tnum mt-0.5 font-sans text-xs text-[#888888]">
            {c ? `${c.total} accounts · ${c.active24h} active today · ${c.new7d} new this week` : "Convex users · sessions · watch state"}
            {data && data.orphans > 0 ? ` · ${data.orphans} orphan rows` : ""}
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={isLoading}
          className="sr-focusable flex h-9 items-center gap-1.5 rounded-[8px] border border-[#333333] bg-[#222222] px-3 font-sans text-[13px] font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A] disabled:opacity-40"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`} />
          <span>{isLoading ? "Loading…" : "Refresh"}</span>
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Tile label="Total Accounts" value={c ? String(c.total) : "—"} sub="viewers + admins" />
        <Tile label="Active" value={c ? String(c.active) : "—"} sub={`${c?.active24h ?? "—"} today`} accent="text-[#10B981]" />
        <Tile label="Completed" value={w ? String(w.completed) : "—"} sub="finished screenings" accent="text-[#10B981]" />
        <Tile label="Queued" value={w ? String(w.queued) : "—"} sub="watchlist titles" accent="text-[#F59E0B]" />
        <Tile label="Resuming" value={w ? String(w.resuming) : "—"} sub="in continue watching" accent="text-[#06B6D4]" />
        <Tile label="Admins" value={c ? String(c.admins) : "—"} sub={`${c?.disabled ?? "—"} disabled`} />
      </div>

      {(c?.total ?? 0) > 0 && (
        <div className="pt-2">
          <div className="flex h-2 w-full overflow-hidden rounded-[4px] bg-[#111111]">
            <div className="h-full bg-[#10B981]" style={{ width: `${activePct}%` }} title={`Active: ${c?.active}`} />
            <div className="h-full bg-[#F59E0B]" style={{ width: `${disabledPct}%` }} title={`Disabled: ${c?.disabled}`} />
            <div className="h-full bg-[#8B5CF6]" style={{ width: `${dormantPct}%` }} title={`Dormant 30d+: ${c?.dormant30d}`} />
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#777777]">
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[#10B981]" /> Active ({activePct.toFixed(0)}%)
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[#F59E0B]" /> Disabled ({disabledPct.toFixed(0)}%)
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[#8B5CF6]" /> Dormant 30d+ ({c?.dormant30d ?? 0})
              </span>
            </div>
            <span className="text-[#666666]">{c?.viewers ?? 0} viewers · {w?.sessionsActive ?? 0} live sessions</span>
          </div>
        </div>
      )}

      {data && data.topTitles.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-[#1C1C1C] pt-3">
          <span className="font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#666666]">
            Top watched:
          </span>
          {data.topTitles.map((t) => (
            <span
              key={t.assetId}
              className="inline-flex items-center gap-1.5 rounded-[6px] border border-[#2A2A2A] bg-[#0F0F0F] px-2 py-1 font-sans text-[11px] text-[#A8A8A8]"
              title={`${t.completions} completions · ${t.queued} queued`}
            >
              <span className="max-w-[160px] truncate font-medium text-white">{t.title}</span>
              <span className="tnum text-[#666666]">×{t.completions}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
