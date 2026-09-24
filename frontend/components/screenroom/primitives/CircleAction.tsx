"use client";

import React from "react";
import { Check, Info, Plus, X } from "lucide-react";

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
        <Check className="h-4 w-4" aria-hidden="true" />
      ) : (
        <Plus className="h-4 w-4" aria-hidden="true" />
      )
    ) : kind === "remove" ? (
      <X className="h-4 w-4" aria-hidden="true" />
    ) : (
      <Info className="h-4 w-4" aria-hidden="true" />
    );
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={kind === "save" ? saved : undefined}
      onClick={onPress}
      className={`sr-focusable flex h-[30px] w-[30px] items-center justify-center rounded-full border transition-colors duration-150 ease-out ${
        kind === "save" && saved
          ? "border-transparent bg-[#E50914] text-white"
          : "border-[#333333] bg-black/60 text-white hover:border-white"
      }`}
    >
      {glyph}
    </button>
  );
}
