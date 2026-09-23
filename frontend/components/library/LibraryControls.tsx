"use client";

import React from "react";
import { Search, SlidersHorizontal } from "lucide-react";

export type FilterOption = "all" | "4k" | "dolby-vision" | "surround" | "processing";
export type SortOption = "recent" | "title" | "duration";

interface LibraryControlsProps {
  search: string;
  onSearchChange: (val: string) => void;
  activeFilter: FilterOption;
  onFilterChange: (filter: FilterOption) => void;
  activeSort: SortOption;
  onSortChange: (sort: SortOption) => void;
  totalCount: number;
  filteredCount: number;
}

export function LibraryControls({
  search,
  onSearchChange,
  activeFilter,
  onFilterChange,
  activeSort,
  onSortChange,
  totalCount,
  filteredCount,
}: LibraryControlsProps) {
  const filterButtons: { id: FilterOption; label: string }[] = [
    { id: "all", label: "All Titles" },
    { id: "4k", label: "4K UHD" },
    { id: "dolby-vision", label: "Dolby Vision" },
    { id: "surround", label: "5.1 Surround" },
    { id: "processing", label: "Mastering" },
  ];

  return (
    <div className="flex flex-col gap-4 border-b border-architectural-subtle pb-6 lg:flex-row lg:items-center lg:justify-between">
      {/* Search Input & Counts */}
      <div className="flex flex-1 items-center gap-3">
        <div className="relative w-full max-w-md">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-tertiary" />
          <input
            type="text"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search titles by name..."
            className="w-full rounded border border-architectural-subtle bg-surface py-2 pl-9 pr-4 text-xs text-white placeholder-text-tertiary outline-none transition-colors focus:border-architectural-hover"
          />
        </div>

        <span className="hidden font-mono text-xs text-text-tertiary sm:inline tabular-nums">
          {filteredCount === totalCount ? `${totalCount} titles` : `${filteredCount} of ${totalCount}`}
        </span>
      </div>

      {/* Filter Pills & Sort Select */}
      <div className="flex flex-wrap items-center gap-2">
        {/* Filter Pills */}
        <div className="flex items-center gap-1 overflow-x-auto">
          {filterButtons.map((btn) => {
            const isActive = activeFilter === btn.id;
            return (
              <button
                key={btn.id}
                type="button"
                onClick={() => onFilterChange(btn.id)}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                  isActive
                    ? "bg-card text-white border border-architectural-subtle"
                    : "text-text-secondary hover:bg-card-hover hover:text-white"
                }`}
              >
                {btn.label}
              </button>
            );
          })}
        </div>

        {/* Sort Select */}
        <div className="flex items-center gap-1.5 border-l border-architectural-subtle pl-2">
          <SlidersHorizontal className="h-3.5 w-3.5 text-text-tertiary" />
          <select
            value={activeSort}
            onChange={(e) => onSortChange(e.target.value as SortOption)}
            className="rounded border border-architectural-subtle bg-surface px-2 py-1 font-mono text-xs text-text-secondary outline-none transition-colors hover:border-architectural-hover"
          >
            <option value="recent">Recently Ingested</option>
            <option value="title">Title (A–Z)</option>
            <option value="duration">Runtime Duration</option>
          </select>
        </div>
      </div>
    </div>
  );
}
