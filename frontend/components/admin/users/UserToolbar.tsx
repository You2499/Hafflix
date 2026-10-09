"use client";

import React from "react";
import { Search, X } from "lucide-react";
import { Dropdown } from "@/components/primitives/Dropdown";
import type { UserSortKey } from "@/lib/user-analytics";

export const USER_SORT_OPTIONS = [
  { value: "newest", label: "Newest First" },
  { value: "oldest", label: "Oldest First" },
  { value: "name", label: "Name A–Z" },
  { value: "lastActive", label: "Recently Active" },
  { value: "mostActive", label: "Most Activity" },
  { value: "mostWatched", label: "Most Watched" },
];

export const USER_ROLE_OPTIONS = [
  { value: "ALL", label: "All Roles" },
  { value: "viewer", label: "Viewers" },
  { value: "admin", label: "Admins" },
];

interface Props {
  searchQuery: string;
  onSearchChange: (v: string) => void;
  statusFilter: "ALL" | "ACTIVE" | "DISABLED";
  onStatusChange: (v: "ALL" | "ACTIVE" | "DISABLED") => void;
  roleFilter: "ALL" | "admin" | "viewer";
  onRoleChange: (v: "ALL" | "admin" | "viewer") => void;
  sort: UserSortKey;
  onSortChange: (v: UserSortKey) => void;
}

export function UserToolbar({
  searchQuery,
  onSearchChange,
  statusFilter,
  onStatusChange,
  roleFilter,
  onRoleChange,
  sort,
  onSortChange,
}: Props) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[#222222] bg-[#181818] p-3">
      <div className="flex flex-1 items-center gap-2 min-w-[220px]">
        <Search className="h-4 w-4 text-[#777777] shrink-0" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Search by username or user ID…"
          className="w-full bg-transparent font-sans text-xs text-white placeholder-[#666666] outline-none"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => onSearchChange("")}
            className="text-[#777777] hover:text-white"
            aria-label="Clear search"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex h-10 items-center rounded-[12px] border border-[#2C2C2C] bg-[#121212] p-1 gap-1 shadow-sm">
          {(["ALL", "ACTIVE", "DISABLED"] as const).map((f) => {
            const active = statusFilter === f;
            return (
              <button
                key={f}
                type="button"
                onClick={() => onStatusChange(f)}
                className={`flex h-full items-center justify-center rounded-[8px] px-3.5 font-sans text-xs transition-all duration-150 ${
                  active
                    ? "bg-[#282828] font-semibold text-white shadow-sm"
                    : "font-medium text-[#888888] hover:text-white hover:bg-white/[0.04]"
                }`}
              >
                {f === "ALL" ? "All" : f === "ACTIVE" ? "Active" : "Disabled"}
              </button>
            );
          })}
        </div>

        <div className="w-40">
          <Dropdown
            value={roleFilter}
            options={USER_ROLE_OPTIONS}
            onChange={(v) => onRoleChange(v as Props["roleFilter"])}
            ariaLabel="Filter by role"
          />
        </div>

        <div className="w-56">
          <Dropdown
            value={sort}
            options={USER_SORT_OPTIONS}
            onChange={(v) => onSortChange(v as UserSortKey)}
            ariaLabel="Sort users"
          />
        </div>
      </div>
    </div>
  );
}
