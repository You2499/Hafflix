"use client";

import React from "react";

interface CircleActionProps {
  kind: "save" | "remove" | "info";
  title: string;
  saved?: boolean;
  onPress: (e: React.MouseEvent) => void;
}

/** 30px overlay circle buttons. Labels name outcomes, never icons alone. */
export function CircleAction({ kind, title, saved, onPress }: CircleActionProps) {
  const label =
    kind === "save"
      ? saved
        ? `Saved. Remove ${title} from watchlist.`
        : `Save ${title} to watchlist.`
      : kind === "remove"
        ? `Remove ${title} from continue watching.`
        : `About ${title}.`;
  const glyph =
    kind === "save" ? (
      saved ? (
        <span className="text-sm font-semibold leading-none" aria-hidden="true">✓</span>
      ) : (
        <span className="text-base font-light leading-none" aria-hidden="true">+</span>
      )
    ) : kind === "remove" ? (
      <span className="text-xs font-light leading-none" aria-hidden="true">×</span>
    ) : (
      <span className="text-sm font-light leading-none" aria-hidden="true">i</span>
    );
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={kind === "save" ? saved : undefined}
      onClick={onPress}
      className={`sr-focusable flex h-[30px] w-[30px] items-center justify-center rounded-full border transition-colors duration-150 ${
        kind === "save" && saved
          ? "border-transparent bg-[#E50914] text-[#07080B]"
          : "border-white/[0.28] bg-black/[0.62] text-white hover:border-white/[0.45]"
      }`}
    >
      {glyph}
    </button>
  );
}
