"use client";

import React from "react";
import { Bookmark, Clapperboard, Search, Tags } from "lucide-react";
import { ActionButton } from "./primitives/ActionButton";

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
      <h2 className="mt-6 font-sans text-title-lg text-white">{title}</h2>
      <p className="mt-2 max-w-[36ch] font-sans text-body-md leading-relaxed text-white/60">{body}</p>
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}

export function EmptyStage({ kind, query, onReset }: EmptyStageProps) {
  const iconClass = "h-16 w-16 text-[#333333]";
  if (kind === "watchlist") {
    return (
      <Shell
        icon={<Bookmark className={iconClass} strokeWidth={1.25} aria-hidden="true" />}
        title="Nothing saved yet."
        body="Select Save on a title to keep it here."
        action={onReset ? (
          <ActionButton
            variant="primary"
            size="md"
            label="Browse titles"
            ariaLabel="Browse titles"
            onPress={onReset}
          />
        ) : undefined}
      />
    );
  }

  if (kind === "search") {
    return (
      <Shell
        icon={<Search className={iconClass} strokeWidth={1.25} aria-hidden="true" />}
        title={query ? `No matches for \u201C${query.slice(0, 40)}\u201D` : "No results."}
        body="Check spelling or try a year."
        action={onReset ? (
          <ActionButton
            variant="primary"
            size="md"
            label="Clear search"
            ariaLabel="Clear search"
            onPress={onReset}
          />
        ) : undefined}
      />
    );
  }

  if (kind === "preparing") {
    return (
      <Shell
        icon={<Clapperboard className={iconClass} strokeWidth={1.25} aria-hidden="true" />}
        title="Preparing titles."
        body="They will appear here when ready."
      />
    );
  }

  if (kind === "unenriched") {
    return (
      <Shell
        icon={<Tags className={iconClass} strokeWidth={1.25} aria-hidden="true" />}
        title="No genres yet."
        body="Add genres in Admin / Metadata."
        action={
          <ActionButton
            variant="primary"
            size="md"
            label="Open admin"
            ariaLabel="Open admin"
            href="/admin"
          />
        }
      />
    );
  }

  return (
    <Shell
      icon={<Clapperboard className={iconClass} strokeWidth={1.25} aria-hidden="true" />}
      title="No titles yet."
      body="Ingest a file in Admin to get started."
    />
  );
}
