"use client";

import React, { useState } from "react";
import Link from "next/link";
import { Play, RotateCcw, EyeOff, Eye } from "lucide-react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useAuth } from "@/components/auth/AuthProvider";
import { formatDuration } from "@/lib/formatters";
import { watchRemaining } from "@/lib/catalog-selectors";
import type { UserDetail } from "./UserOverviewTab";

export function UserContinueTab({
  userId,
  detail,
  onActionDone,
}: {
  userId: string;
  detail: UserDetail;
  onActionDone: (msg: string) => void;
}) {
  const { token } = useAuth();
  const resetMut = useMutation(api.adminUsers.resetProgress);
  const dismissMut = useMutation(api.adminUsers.dismissContinue);
  const restoreMut = useMutation(api.adminUsers.restoreContinue);
  const [busy, setBusy] = useState<string | null>(null);

  const rows = [...detail.continueWatching].sort((a, b) => b.updatedAt - a.updatedAt);

  const run = async (key: string, fn: () => Promise<unknown>, msg: string) => {
    if (!token) return;
    setBusy(key);
    try {
      await fn();
      onActionDone(msg);
    } catch (e) {
      onActionDone(`Action failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  if (rows.length === 0) {
    return (
      <div className="rounded-[14px] border border-[#222222] bg-[#0F0F0F] p-10 text-center font-sans text-xs text-[#888888]">
        Nothing in Continue Watching. Titles appear here after ~30s of playback.
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {rows.map((r) => {
        const pct =
          r.duration_seconds > 0
            ? Math.min(100, Math.max(0, (r.position_seconds / r.duration_seconds) * 100))
            : 0;
        const art = `/media/${r.assetId}/title-treatment-source.webp`;
        const key = String(r._id);
        return (
          <div
            key={key}
            className="flex items-center gap-4 rounded-[10px] border border-[#1E1E1E] bg-[#0F0F0F] px-3 py-2.5"
          >
            <div className="relative flex h-16 w-11 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-[#262626] bg-[#0E0E0E]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={r.movie?.posterUrl ? art : art}
                alt=""
                className="h-full w-full object-cover"
                onError={(e) => {
                  const el = e.currentTarget;
                  if (r.movie?.posterUrl && el.src !== r.movie.posterUrl) {
                    el.src = r.movie.posterUrl;
                  } else {
                    el.style.display = "none";
                  }
                }}
              />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="truncate font-sans text-[13px] font-medium text-white">
                  {r.movie?.title ?? detail.movies[r.assetId]?.title ?? r.assetId}
                </p>
                {r.completed ? (
                  <span className="rounded-[4px] bg-[#222222] px-1.5 py-0.5 font-sans text-[10px] font-semibold uppercase text-[#888888]">
                    Dismissed
                  </span>
                ) : null}
              </div>
              <p className="tnum mt-0.5 font-sans text-[11px] text-[#888888]">
                {formatDuration(r.position_seconds)} / {formatDuration(r.duration_seconds)} ·{" "}
                {watchRemaining(r.position_seconds, r.duration_seconds)}
              </p>
              <div className="mt-1.5 h-1.5 w-full max-w-[280px] overflow-hidden rounded-[4px] bg-[#222222]">
                <div className="h-full bg-white" style={{ width: `${pct}%` }} />
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
              <Link
                href={`/watch/${r.assetId}`}
                className="flex h-7 items-center gap-1 rounded-[6px] bg-white px-2.5 font-sans text-xs font-semibold text-black hover:bg-[#E8E8E8]"
              >
                <Play className="h-3 w-3 fill-black" />
                <span>Play</span>
              </Link>
              {!r.completed ? (
                <>
                  <button
                    type="button"
                    disabled={busy === key}
                    onClick={() => void run(key, () => resetMut({ authToken: token!, userId, assetId: r.assetId }), `Reset resume for "${r.movie?.title ?? r.assetId}".`)}
                    title="Reset to beginning"
                    className="flex h-7 items-center gap-1 rounded-[6px] border border-[#333333] bg-[#222222] px-2.5 font-sans text-xs text-[#CCCCCC] hover:text-white disabled:opacity-40"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Restart</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy === key}
                    onClick={() => void run(key, () => dismissMut({ authToken: token!, userId, assetId: r.assetId }), `Dismissed "${r.movie?.title ?? r.assetId}" from Continue Watching.`)}
                    title="Dismiss from Continue Watching"
                    className="flex h-7 w-7 items-center justify-center rounded-[6px] border border-[#333333] text-[#888888] hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300 disabled:opacity-40"
                  >
                    <EyeOff className="h-3 w-3" />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={busy === key}
                  onClick={() => void run(key, () => restoreMut({ authToken: token!, userId, assetId: r.assetId }), `Restored "${r.movie?.title ?? r.assetId}" to Continue Watching.`)}
                  title="Restore to Continue Watching"
                  className="flex h-7 items-center gap-1 rounded-[6px] border border-emerald-500/40 bg-emerald-500/10 px-2.5 font-sans text-xs text-emerald-400 disabled:opacity-40"
                >
                  <Eye className="h-3 w-3" />
                  <span>Restore</span>
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
