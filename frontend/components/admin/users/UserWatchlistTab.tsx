"use client";

import React, { useState } from "react";
import Link from "next/link";
import { Play, Trash2 } from "lucide-react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useAuth } from "@/components/auth/AuthProvider";
import { formatDateYYYYMMDD } from "@/lib/user-analytics";
import type { UserDetail } from "./UserOverviewTab";

export function UserWatchlistTab({
  userId,
  detail,
  onActionDone,
}: {
  userId: string;
  detail: UserDetail;
  onActionDone: (msg: string) => void;
}) {
  const { token } = useAuth();
  const removeMut = useMutation(api.adminUsers.removeWatchlistItem);
  const [busy, setBusy] = useState<string | null>(null);

  const rows = [...detail.watchlist].sort((a, b) => b.addedAt - a.addedAt);

  const runRemove = async (assetId: string, title: string) => {
    if (!token) return;
    const key = `rm:${assetId}`;
    setBusy(key);
    try {
      await removeMut({ authToken: token, userId, assetId });
      onActionDone(`Removed "${title}" from watchlist.`);
    } catch (e) {
      onActionDone(`Remove failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  if (rows.length === 0) {
    return (
      <div className="rounded-[14px] border border-[#222222] bg-[#0F0F0F] p-10 text-center font-sans text-xs text-[#888888]">
        Watchlist is empty. Titles the viewer bookmarks will queue here.
      </div>
    );
  }

  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
      {rows.map((w) => {
        const title = w.movie?.title ?? detail.movies[w.assetId]?.title ?? w.assetId;
        const poster = w.movie?.posterUrl ?? detail.movies[w.assetId]?.posterUrl ?? null;
        const key = `rm:${w.assetId}`;
        return (
          <div
            key={String(w._id)}
            className="group relative overflow-hidden rounded-[10px] bg-[#0F0F0F] ring-1 ring-white/[0.06]"
          >
            <div className="relative aspect-[2/3] w-full overflow-hidden bg-[#141414]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`/media/${w.assetId}/title-treatment-source.webp`}
                alt={title}
                className="h-full w-full object-cover"
                loading="lazy"
                onError={(e) => {
                  if (poster && e.currentTarget.src !== poster) e.currentTarget.src = poster;
                  else e.currentTarget.style.display = "none";
                }}
              />
              <div className="absolute right-2 top-2 z-10 opacity-0 transition-opacity group-hover:opacity-100">
                <button
                  type="button"
                  disabled={busy === key}
                  onClick={() => void runRemove(w.assetId, title)}
                  aria-label={`Remove ${title} from watchlist`}
                  className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-black/70 text-[#A3A3A3] backdrop-blur-md hover:bg-[#E60023] hover:text-white disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-0 transition-opacity group-hover:opacity-100">
                <Link
                  href={`/watch/${w.assetId}`}
                  className="pointer-events-auto flex h-11 w-11 items-center justify-center rounded-full bg-white text-black shadow-2xl hover:scale-110"
                  title={`Play ${title}`}
                >
                  <Play className="h-4 w-4 fill-black translate-x-0.5" />
                </Link>
              </div>
            </div>
            <div className="p-2.5">
              <p className="truncate font-sans text-xs font-medium text-white" title={title}>
                {title}
              </p>
              <p className="tnum mt-0.5 font-sans text-[10px] text-[#666666]">
                Queued {formatDateYYYYMMDD(w.addedAt)}
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
}
