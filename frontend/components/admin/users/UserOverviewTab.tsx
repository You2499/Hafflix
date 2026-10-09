"use client";

import React from "react";
import Link from "next/link";
import { Play, MonitorSmartphone, Sparkles } from "lucide-react";
import { formatDuration } from "@/lib/formatters";
import { formatDateYYYYMMDD, formatSessionExpiry, relativeTime } from "@/lib/user-analytics";

export type UserDetail = {
  profile: { _id: string; username: string; role: string; active: boolean; createdAt: number; updatedAt: number; lastActiveAt?: number; activityCount?: number };
  counts: { watchlist: number; resuming: number; completed: number; sessions: number };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  watchlist: Array<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  continueWatching: Array<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  history: Array<any>;
  sessions: Array<{ _id: string; tokenPrefix: string; createdAt: number; expiresAt: number; expired: boolean; isCurrent?: boolean }>;
  spotlight: { picks: Array<{ assetId: string; pickedAt: number }>; state: Array<{ assetId: string; savedAt: number; tab?: string }> };
  movies: Record<string, { title?: string; posterUrl?: string | null }>;
  isSelf: boolean;
};

function artFor(assetId: string) {
  // Treatment-source poster is the primary artwork; snapshot fallbacks are
  // handled by the img onError chain at the call site.
  return `/media/${assetId}/title-treatment-source.webp`;
}

export function UserOverviewTab({ detail }: { detail: UserDetail }) {
  const recent = [...detail.history].sort((a, b) => b.watchedAt - a.watchedAt).slice(0, 5);
  const resuming = [...detail.continueWatching]
    .filter((r) => !r.completed)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 3);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "Completed", value: detail.counts.completed, sub: "finished screenings" },
          { label: "Queued", value: detail.counts.watchlist, sub: "in watchlist" },
          { label: "Resuming", value: detail.counts.resuming, sub: "continue watching" },
          { label: "Sessions", value: detail.counts.sessions, sub: "bearer tokens" },
        ].map((m) => (
          <div key={m.label} className="rounded-[8px] border border-[#222222] bg-[#0F0F0F] p-3.5">
            <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.08em] text-[#888888]">{m.label}</p>
            <p className="tnum mt-1 font-sans text-[17px] font-bold text-white">{m.value}</p>
            <p className="mt-0.5 font-sans text-[10px] text-[#666666]">{m.sub}</p>
          </div>
        ))}
      </div>

      {resuming.length > 0 && (
        <div className="rounded-[14px] border border-[#222222] bg-[#0F0F0F] p-4">
          <p className="font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
            Now Resuming
          </p>
          <div className="mt-3 space-y-2.5">
            {resuming.map((r) => {
              const pct = r.duration_seconds > 0 ? Math.min(100, Math.max(0, (r.position_seconds / r.duration_seconds) * 100)) : 0;
              return (
                <div key={r._id} className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="truncate font-sans text-[13px] font-medium text-white">{r.movie?.title ?? r.assetId}</p>
                      <span className="tnum shrink-0 font-sans text-[11px] text-[#888888]">{pct.toFixed(0)}%</span>
                    </div>
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-[4px] bg-[#222222]">
                      <div className="h-full bg-white" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                  <Link
                    href={`/watch/${r.assetId}`}
                    className="flex h-8 shrink-0 items-center gap-1 rounded-[8px] bg-white px-3 font-sans text-xs font-semibold text-black hover:bg-[#E8E8E8]"
                  >
                    <Play className="h-3 w-3 fill-black" />
                    <span>Play</span>
                  </Link>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="rounded-[14px] border border-[#222222] bg-[#0F0F0F] p-4">
        <p className="font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
          Recent Screenings
        </p>
        {recent.length === 0 ? (
          <p className="mt-2 font-sans text-xs text-[#666666]">No completed screenings yet.</p>
        ) : (
          <div className="mt-2 space-y-1">
            {recent.map((h) => {
              const art = artFor(h.assetId);
              return (
                <div key={h._id} className="flex items-center gap-3 rounded-[10px] px-2 py-2 hover:bg-white/[0.04]">
                  <div className="relative flex h-14 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-[#262626] bg-[#0E0E0E]">
                    {art ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={art} alt="" className="h-full w-full object-cover"
                        onError={(e) => { e.currentTarget.style.display = "none"; }} />
                    ) : null}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-sans text-[13px] font-medium text-white">{h.movie?.title ?? h.assetId}</p>
                    <p className="tnum font-sans text-[11px] text-[#888888]">
                      {formatDateYYYYMMDD(h.watchedAt)} · {formatDuration(h.duration_seconds)}
                      {h.sessionCount > 1 ? ` · ×${h.sessionCount}` : ""}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-[14px] border border-[#222222] bg-[#0F0F0F] p-4">
          <p className="flex items-center gap-1.5 font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
            <MonitorSmartphone className="h-3.5 w-3.5" /> Sessions ({detail.sessions.length})
          </p>
          {detail.sessions.length === 0 ? (
            <p className="mt-2 font-sans text-xs text-[#666666]">No active tokens.</p>
          ) : (
            <div className="mt-2 space-y-1.5">
              {detail.sessions.slice(0, 4).map((s) => (
                <div key={s._id} className="flex items-center justify-between gap-2 font-sans text-[11px]">
                  <div className="flex items-center gap-1.5">
                    <span className="terminal text-[#A8A8A8]">…{s.tokenPrefix}</span>
                    {s.isCurrent && (
                      <span className="rounded bg-emerald-500/15 border border-emerald-500/30 px-1 py-0.2 font-sans text-[9px] text-emerald-400">
                        Current
                      </span>
                    )}
                  </div>
                  <span className="tnum text-[#666666]">
                    {formatSessionExpiry(s.expiresAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="rounded-[14px] border border-[#222222] bg-[#0F0F0F] p-4">
          <p className="flex items-center gap-1.5 font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
            <Sparkles className="h-3.5 w-3.5" /> Hero Rotation
          </p>
          {detail.spotlight.picks.length === 0 && detail.spotlight.state.length === 0 ? (
            <p className="mt-2 font-sans text-xs text-[#666666]">No billboard picks recorded.</p>
          ) : (
            <div className="mt-2 space-y-1.5 font-sans text-[11px] text-[#A8A8A8]">
              {detail.spotlight.state.map((s, i) => (
                <p key={i} className="tnum truncate">
                  Pinned: {detail.movies[s.assetId]?.title ?? s.assetId} · {s.tab ?? "home"}
                </p>
              ))}
              {detail.spotlight.picks.slice(0, 3).map((p, i) => (
                <p key={i} className="tnum truncate text-[#666666]">
                  {detail.movies[p.assetId]?.title ?? p.assetId} · {relativeTime(p.pickedAt)}
                </p>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
