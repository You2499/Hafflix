"use client";

import React from "react";
import { Bookmark, Clapperboard, Film, Search, Tags, Tv } from "lucide-react";
import { ActionButton } from "./primitives/ActionButton";

export type EmptyKind = "library" | "watchlist" | "search" | "preparing" | "unenriched" | "shows";

interface EmptyStageProps {
  kind: EmptyKind;
  query?: string;
  onReset?: () => void;
  onViewQueue?: () => void;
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
    <section
      role="region"
      aria-label={title}
      className="mx-auto flex min-h-[44vh] max-w-[500px] flex-col items-center justify-center px-6 py-16 text-center select-none"
    >
      <div className="flex h-16 w-16 items-center justify-center rounded-[16px] bg-[#141414] ring-1 ring-inset ring-white/[0.06] text-[#8E8E8E] shadow-lg">
        {icon}
      </div>
      <h2 className="mt-6 font-sans text-[22px] font-semibold tracking-[-0.3px] text-white">
        {title}
      </h2>
      <p className="mt-2.5 max-w-[40ch] font-sans text-sm leading-relaxed text-[#8E8E8E]">
        {body}
      </p>
      {action && <div className="mt-6">{action}</div>}
    </section>
  );
}

export function EmptyStage({ kind, query, onReset, onViewQueue }: EmptyStageProps) {
  const iconClass = "h-8 w-8 text-[#8E8E8E]";

  if (kind === "search") {
    return (
      <Shell
        icon={<Search className={iconClass} strokeWidth={1.5} aria-hidden="true" />}
        title={query ? `No matches for \u201C${query.slice(0, 36)}\u201D` : "No matching titles."}
        body="Check your spelling, or try searching by release year, director, or a different genre."
        action={
          onReset ? (
            <ActionButton
              variant="primary"
              size="md"
              label="Clear search"
              ariaLabel="Clear search filter"
              onPress={onReset}
            />
          ) : undefined
        }
      />
    );
  }

  if (kind === "preparing") {
    return (
      <Shell
        icon={<Film className={iconClass} strokeWidth={1.5} aria-hidden="true" />}
        title="Preparing your titles."
        body="Movies are actively encoding and packaging. They will appear in your catalog automatically as renditions finish."
        action={
          onViewQueue ? (
            <ActionButton
              variant="secondary"
              size="md"
              label="Check processing queue"
              ariaLabel="Check processing queue"
              onPress={onViewQueue}
            />
          ) : (
            <ActionButton
              variant="secondary"
              size="md"
              label="Check processing queue"
              ariaLabel="Check processing queue in admin console"
              href="/admin"
            />
          )
        }
      />
    );
  }

  if (kind === "unenriched") {
    return (
      <Shell
        icon={<Tags className={iconClass} strokeWidth={1.5} aria-hidden="true" />}
        title="Titles need metadata."
        body="Your library contains ingested video files, but TMDB artwork and genre classifications haven’t been assigned yet."
        action={
          <ActionButton
            variant="primary"
            size="md"
            label="Open Metadata Studio"
            ariaLabel="Open Metadata Studio in admin"
            href="/admin"
          />
        }
      />
    );
  }

  if (kind === "watchlist") {
    return (
      <Shell
        icon={<Bookmark className={iconClass} strokeWidth={1.5} aria-hidden="true" />}
        title="Your watchlist is clear."
        body="Select Save on any title card to keep track of films you want to screen later."
        action={
          onReset ? (
            <ActionButton
              variant="primary"
              size="md"
              label="Browse catalog"
              ariaLabel="Browse catalog"
              onPress={onReset}
            />
          ) : undefined
        }
      />
    );
  }

  if (kind === "shows") {
    return (
      <Shell
        icon={<Tv className={iconClass} strokeWidth={1.5} aria-hidden="true" />}
        title="Television & Series"
        body="No TV series in library yet. Feature films are available to stream in Movies, and new episodic series will arrive here automatically."
        action={
          onReset ? (
            <ActionButton
              variant="primary"
              size="md"
              label="Explore Movies"
              ariaLabel="Switch to Movies catalog"
              onPress={onReset}
            />
          ) : undefined
        }
      />
    );
  }

  // kind === "library"
  return (
    <Shell
      icon={<Clapperboard className={iconClass} strokeWidth={1.5} aria-hidden="true" />}
      title="Your library is empty."
      body="Ingest master video files through the admin console to generate adaptive HLS ladders and publish titles."
      action={
        onViewQueue ? (
          <ActionButton
            variant="primary"
            size="md"
            label="Check processing queue"
            ariaLabel="Check processing queue"
            onPress={onViewQueue}
          />
        ) : (
          <ActionButton
            variant="primary"
            size="md"
            label="Open Admin Console"
            ariaLabel="Open Admin Console to ingest movies"
            href="/admin"
          />
        )
      }
    />
  );
}
