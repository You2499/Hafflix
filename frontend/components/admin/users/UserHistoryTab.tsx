"use client";

import React, { useMemo, useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useAuth } from "@/components/auth/AuthProvider";
import { formatDuration } from "@/lib/formatters";
import { formatDateYYYYMMDD, getDateGroupLabel } from "@/lib/user-analytics";
import { ConfirmationModal } from "@/components/admin/ConfirmationModal";
import type { UserDetail } from "./UserOverviewTab";

export function UserHistoryTab({
  userId,
  detail,
  onActionDone,
}: {
  userId: string;
  detail: UserDetail;
  onActionDone: (msg: string) => void;
}) {
  const { token } = useAuth();
  const removeMut = useMutation(api.adminUsers.removeHistoryItem);
  const clearMut = useMutation(api.adminUsers.clearHistory);
  const [busy, setBusy] = useState<string | null>(null);
  const [showClear, setShowClear] = useState(false);

  const grouped = useMemo(() => {
    const map = new Map<string, { label: string; latest: number; items: UserDetail["history"] }>();
    for (const item of detail.history) {
      const label = getDateGroupLabel(item.watchedAt);
      const e = map.get(label);
      if (e) {
        e.items.push(item);
        e.latest = Math.max(e.latest, item.watchedAt);
      } else {
        map.set(label, { label, latest: item.watchedAt, items: [item] });
      }
    }
    return [...map.values()]
      .map((g) => ({ ...g, items: [...g.items].sort((a, b) => b.watchedAt - a.watchedAt) }))
      .sort((a, b) => b.latest - a.latest);
  }, [detail.history]);

  const runRemove = async (assetId: string, title: string) => {
    if (!token) return;
    const key = `rm:${assetId}`;
    setBusy(key);
    try {
      await removeMut({ authToken: token, userId, assetId });
      onActionDone(`Removed "${title}" from viewing history.`);
    } catch (e) {
      onActionDone(`Remove failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const runClear = async () => {
    if (!token) return;
    setBusy("clear");
    try {
      const r = await clearMut({ authToken: token, userId });
      setShowClear(false);
      onActionDone(`Cleared ${r.cleared} screening${r.cleared === 1 ? "" : "s"}.`);
    } catch (e) {
      onActionDone(`Clear failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  if (detail.history.length === 0) {
    return (
      <div className="rounded-[14px] border border-[#222222] bg-[#0F0F0F] p-10 text-center font-sans text-xs text-[#888888]">
        No completed screenings. Only titles watched to completion are recorded here.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <p className="font-sans text-xs text-[#888888]">
          {detail.history.length} {detail.history.length === 1 ? "title" : "titles"} completed
        </p>
        <button
          type="button"
          onClick={() => setShowClear(true)}
          className="rounded-[6px] border border-[#333333] px-3 py-1.5 font-sans text-xs font-medium text-[#A3A3A3] transition-colors hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-400"
        >
          Clear All History
        </button>
      </div>

      {grouped.map((g) => (
        <div key={g.label} className="space-y-2">
          <span className="block font-sans text-xs font-semibold uppercase tracking-wider text-[#8E8E8E]">
            {g.label}
          </span>
          <div className="space-y-2">
            {g.items.map((h) => {
              const title = h.movie?.title ?? detail.movies[h.assetId]?.title ?? h.assetId;
              const art = h.movie?.posterUrl ?? detail.movies[h.assetId]?.posterUrl ?? null;
              const key = `rm:${h.assetId}`;
              return (
                <div
                  key={String(h._id)}
                  className="flex items-center gap-4 rounded-[10px] border border-[#1E1E1E] bg-[#0F0F0F] px-3 py-2.5"
                >
                  <div className="relative aspect-[2/3] h-16 w-11 shrink-0 overflow-hidden rounded-[6px] bg-[#141414] ring-1 ring-white/[0.06]">
                    {art ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={`/media/${h.assetId}/title-treatment-source.webp`}
                        alt=""
                        className="h-full w-full object-cover"
                        onError={(e) => {
                          if (art && e.currentTarget.src !== art) e.currentTarget.src = art;
                          else e.currentTarget.style.display = "none";
                        }}
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center p-1.5 text-[10px] text-[#525252]">
                        {title.slice(0, 2).toUpperCase()}
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-sans text-[13px] font-medium text-white">{title}</p>
                    <p className="tnum mt-0.5 font-sans text-[11px] text-[#888888]">
                      {formatDateYYYYMMDD(h.watchedAt)} · {formatDuration(h.duration_seconds)}
                      {h.sessionCount > 1 ? ` · ×${h.sessionCount} screenings` : ""}
                      {h.qualityBadge ? ` · ${h.qualityBadge}` : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="hidden rounded-[6px] border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 font-sans text-[10px] font-medium text-emerald-400 sm:inline">
                      Done
                    </span>
                    <button
                      type="button"
                      disabled={busy === key}
                      onClick={() => void runRemove(h.assetId, title)}
                      title="Remove from history"
                      aria-label={`Remove ${title} from history`}
                      className="flex h-7 w-7 items-center justify-center rounded-[6px] border border-[#2E2E2E] text-[#737373] transition-colors hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-400 disabled:opacity-40"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}

      <ConfirmationModal
        isOpen={showClear}
        title={`Clear ${detail.history.length} screening${detail.history.length === 1 ? "" : "s"}?`}
        description={`Removes the entire viewing ledger for "${detail.profile.username}". Continue Watching and Watchlist are untouched. Cannot be undone.`}
        details={`User ID: ${userId}`}
        confirmLabel="Clear History"
        variant="danger"
        isLoading={busy === "clear"}
        onConfirm={() => void runClear()}
        onCancel={() => setShowClear(false)}
      />
    </div>
  );
}

export function HistoryAgainIcon() {
  return <RotateCcw className="h-3 w-3" />;
}
