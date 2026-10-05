"use client";

import React, { useEffect, useState } from "react";
import { Clapperboard } from "lucide-react";

interface TmdbCurrentData {
  tmdb_id: number | null;
  tagline: string | null;
  runtime_min: number | null;
  genres: string[];
  vote_average: number | null;
  vote_count: number | null;
  backdrop_url: string | null;
  cast: Array<{ name: string; character: string | null; profile_url: string | null; order: number }>;
}

interface TmdbCurrentPanelProps {
  assetId: string;
  refreshTick: number;
  onLoaded: (data: TmdbCurrentData | null) => void;
}

/** Read-only view of imported TMDB data (Metadata tab). Empty when never imported. */
export function TmdbCurrentPanel({ assetId, refreshTick, onLoaded }: TmdbCurrentPanelProps) {
  const [data, setData] = useState<TmdbCurrentData | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetch(`/api/v3/assets/${assetId}/tmdb/current`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        if (cancelled || !payload) return;
        const next = payload as TmdbCurrentData;
        setData(next);
        onLoaded(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [assetId, refreshTick]);

  const hasAnything =
    data != null &&
    (data.tmdb_id != null ||
      data.cast.length > 0 ||
      (data.genres?.length ?? 0) > 0 ||
      data.backdrop_url != null);
  if (!hasAnything) return null;

  return (
    <div className="space-y-4 rounded-[14px] border border-[#222222] bg-[#181818] p-5">
      <div className="flex items-center gap-2">
        <Clapperboard className="h-4 w-4 text-[#888888]" aria-hidden="true" />
        <h3 className="font-sans text-[15px] font-semibold text-white">Details</h3>
        {data.tmdb_id != null && (
          <span className="ml-auto font-sans tnum text-[11px] text-text-tertiary">TMDB {data.tmdb_id}</span>
        )}
      </div>

      {(data.tagline || data.runtime_min != null || (data.genres?.length ?? 0) > 0 || data.vote_average != null) && (
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-xs sm:grid-cols-2">
          {data.tagline && (
            <div className="sm:col-span-2">
              <dt className="font-sans tnum text-[10px] uppercase tracking-[0.08em] text-text-tertiary">Tagline</dt>
              <dd className="mt-0.5 italic text-[#D4D4D4]">{data.tagline}</dd>
            </div>
          )}
          {data.runtime_min != null && (
            <div>
              <dt className="font-sans tnum text-[10px] uppercase tracking-[0.08em] text-text-tertiary">Runtime</dt>
              <dd className="mt-0.5 text-white">{data.runtime_min} min</dd>
            </div>
          )}
          {(data.genres?.length ?? 0) > 0 && (
            <div>
              <dt className="font-sans tnum text-[10px] uppercase tracking-[0.08em] text-text-tertiary">Genres</dt>
              <dd className="mt-0.5 text-white">{(data.genres ?? []).join(" · ")}</dd>
            </div>
          )}
          {data.vote_average != null && data.vote_average > 0 && (
            <div>
              <dt className="font-sans tnum text-[10px] uppercase tracking-[0.08em] text-text-tertiary">Rating</dt>
              <dd className="tnum mt-0.5 font-sans text-white">
                {data.vote_average.toFixed(1)}
                {data.vote_count ? <span className="text-text-tertiary"> · {data.vote_count} votes</span> : null}
              </dd>
            </div>
          )}
          {data.backdrop_url && (
            <div>
              <dt className="font-sans tnum text-[10px] uppercase tracking-[0.08em] text-text-tertiary">Backdrop</dt>
              <dd className="mt-1.5">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={data.backdrop_url} alt="" loading="lazy" className="aspect-video w-56 rounded-[8px] border border-[#222222] object-cover" />
              </dd>
            </div>
          )}
        </dl>
      )}

      {data.cast.length > 0 && (
        <div>
          <p className="font-sans tnum text-[10px] uppercase tracking-[0.08em] text-text-tertiary">
            Cast · {data.cast.length}
          </p>
          <div className="scrollbar-none mt-2 flex gap-2.5 overflow-x-auto pb-1">
            {data.cast.map((member) => (
              <div key={`${member.name}-${member.order}`} className="w-[68px] shrink-0 text-center">
                {member.profile_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={member.profile_url} alt="" loading="lazy" className="h-[68px] w-[68px] rounded-full object-cover" />
                ) : (
                  <div className="flex h-[68px] w-[68px] items-center justify-center rounded-full bg-[#222222] font-sans tnum text-sm text-white/45" aria-hidden="true">
                    {member.name.charAt(0)}
                  </div>
                )}
                <p className="mt-1 truncate text-[11px] font-semibold text-white">{member.name}</p>
                {member.character && <p className="truncate text-[10px] text-white/60">{member.character}</p>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
