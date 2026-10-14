"use client";

import React from "react";
import { useQuery } from "convex/react";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { api } from "@/convex/_generated/api";

export function UserTunerTab({ userId }: { userId: string }) {
  const votes = useQuery(api.tuner.listByUser, { userId });

  if (votes === undefined) {
    return (
      <div className="space-y-2" aria-label="Loading tuner votes">
        <div className="sr-skeleton h-12 w-full" />
        <div className="sr-skeleton h-12 w-full" />
      </div>
    );
  }

  if (votes.length === 0) {
    return (
      <p className="text-[13px] text-[#888888]">
        No Tuner votes — Likes here feed Acquisition Radar only, never catalog taste.
      </p>
    );
  }

  const likes = votes.filter((v) => v.signal === "like").length;
  const nots = votes.length - likes;

  return (
    <div>
      <p className="tnum mb-3 text-[13px] text-white">
        {likes} liked · {nots} not for them
      </p>
      <ul className="space-y-2">
        {votes.map((v) => (
          <li
            key={`${v.tmdbId}-${v.updatedAt}`}
            className="flex items-center gap-3 rounded-[10px] border border-[#2A2A2A] bg-[#1A1A1A] px-3 py-2"
          >
            {v.posterUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={v.posterUrl}
                alt=""
                loading="lazy"
                className="h-12 w-8 shrink-0 rounded-[6px] border border-[#2A2A2A] object-cover"
              />
            ) : (
              <span className="flex h-12 w-8 shrink-0 items-center justify-center rounded-[6px] bg-[#242424] text-[11px] text-[#777777]">
                {v.title.charAt(0)}
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium text-white" title={v.title}>
                {v.title}
              </span>
              <span className="tnum block text-[11px] text-[#777777]">
                TMDB {v.tmdbId} · {new Date(v.updatedAt).toLocaleDateString()}
              </span>
            </span>
            <span
              className={`inline-flex items-center gap-1.5 rounded-[6px] px-2 py-1 text-[11px] font-semibold ${
                v.signal === "like"
                  ? "bg-[#E60023]/15 text-rose-300 ring-1 ring-[#E60023]/30"
                  : "bg-white/5 text-[#A8A8A8] ring-1 ring-white/10"
              }`}
            >
              {v.signal === "like" ? (
                <ThumbsUp className="h-3 w-3" aria-hidden="true" />
              ) : (
                <ThumbsDown className="h-3 w-3" aria-hidden="true" />
              )}
              {v.signal === "like" ? "Like" : "Not for Me"}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
