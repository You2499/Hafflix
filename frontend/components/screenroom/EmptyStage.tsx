"use client";

import React from "react";
import Link from "next/link";
import { Bookmark, Clapperboard, Search, Tags } from "lucide-react";

export type EmptyKind = "library" | "watchlist" | "search" | "preparing" | "unenriched";

interface EmptyStageProps {
  kind: EmptyKind;
  query?: string;
  onReset?: () => void;
}

function Shell({
  icon,
  title,
  body,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="mx-auto flex min-h-[40vh] max-w-[480px] flex-col items-center justify-center px-8 py-16 text-center">
      {icon}
      <h2 className="mt-6 text-[22px] font-semibold text-white">{title}</h2>
      <p className="mt-2 max-w-[36ch] text-sm leading-relaxed text-white/60">{body}</p>
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}

export function EmptyStage({ kind, query, onReset }: EmptyStageProps) {
  if (kind === "watchlist") {
    return (
      <Shell
        icon={<Bookmark className="h-16 w-16 text-white/[0.28]" strokeWidth={1.25} aria-hidden="true" />}
        title="Nothing saved yet"
        body="Press Save on any title to keep it here."
        action={
          onReset ? (
            <button
              type="button"
              onClick={onReset}
              className="sr-focusable flex h-10 items-center rounded-lg bg-[#F2F0EA] px-4 text-sm font-medium text-black transition hover:bg-white"
            >
              Browse titles
            </button>
          ) : undefined
        }
      />
    );
  }

  if (kind === "search") {
    return (
      <Shell
        icon={<Search className="h-16 w-16 text-white/[0.28]" strokeWidth={1.25} aria-hidden="true" />}
        title={query ? `No matches for \u201C${query.slice(0, 40)}\u201D` : "No results"}
        body="Check spelling or try a year."
        action={
          onReset ? (
            <button
              type="button"
              onClick={onReset}
              className="sr-focusable flex h-10 items-center rounded-lg bg-[#F2F0EA] px-4 text-sm font-medium text-black transition hover:bg-white"
            >
              Clear search
            </button>
          ) : undefined
        }
      />
    );
  }

  if (kind === "preparing") {
    return (
      <Shell
        icon={<Clapperboard className="h-16 w-16 text-white/[0.28]" strokeWidth={1.25} aria-hidden="true" />}
        title="Titles are being prepared"
        body="They will appear here when ready."
      />
    );
  }

  if (kind === "unenriched") {
    return (
      <Shell
        icon={<Tags className="h-16 w-16 text-white/[0.28]" strokeWidth={1.25} aria-hidden="true" />}
        title="No enriched titles yet"
        body="Titles without TMDB genres earn no homepage rows. Enrich them in Admin → Metadata."
        action={
          <Link
            href="/admin"
            className="sr-focusable flex h-10 items-center rounded-lg bg-[#F2F0EA] px-4 text-sm font-medium text-black transition hover:bg-white"
          >
            Open admin
          </Link>
        }
      />
    );
  }

  return (
    <Shell
      icon={<Clapperboard className="h-16 w-16 text-white/[0.28]" strokeWidth={1.25} aria-hidden="true" />}
      title="Nothing here yet"
      body="Titles will appear here when added."
    />
  );
}
