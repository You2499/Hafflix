"use client";

import React, { useState, useMemo, useEffect, useRef } from "react";
import { Search, X, ChevronRight } from "lucide-react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { DialogShell } from "@/components/screenroom/primitives/DialogShell";
import { ProfileAvatar } from "./ProfileAvatar";

interface AllProfilesDirectoryModalProps {
  open: boolean;
  onClose: () => void;
  onSelectProfile: (username: string) => void;
}

export function AllProfilesDirectoryModal({
  open,
  onClose,
  onSelectProfile,
}: AllProfilesDirectoryModalProps) {
  const allUsers = useQuery(api.users.listAllActive);
  const [search, setSearch] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setSearch("");
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [open]);

  const filteredUsers = useMemo(() => {
    if (!allUsers) return [];
    const query = search.trim().toLowerCase();
    if (!query) return allUsers;
    return allUsers.filter((u) => u.username.toLowerCase().includes(query));
  }, [allUsers, search]);

  return (
    <DialogShell
      open={open}
      onClose={onClose}
      labelledBy="directory-dialog-title"
      width="sm"
      className="p-0 overflow-hidden bg-[#141414] border border-[#262626]"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[#242424] px-5 py-3.5">
        <div>
          <h2 id="directory-dialog-title" className="text-sm font-bold text-white tracking-tight">
            Account Directory
          </h2>
          <p className="text-xs text-[#8E8E8E] mt-0.5">
            Select a profile to sign in
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close directory"
          className="rounded-md p-1.5 text-[#8E8E8E] hover:text-white hover:bg-white/5 transition-colors"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Search Input */}
      <div className="p-3 border-b border-[#242424] bg-[#0E0E0E]">
        <div className="relative flex items-center">
          <Search className="absolute left-3.5 h-4 w-4 text-[#737373] pointer-events-none" />
          <input
            ref={inputRef}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search profiles by name…"
            className="w-full bg-[#181818] border border-[#2A2A2A] rounded-[8px] pl-10 pr-9 py-2 text-sm text-white placeholder-[#666] outline-none focus:border-[#E60023] transition-colors"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              aria-label="Clear search"
              className="absolute right-3 text-[#737373] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Profiles List — generous rhythm so adjacent hover washes never touch */}
      <div className="max-h-72 overflow-y-auto p-1.5 space-y-1.5">
        {allUsers === undefined ? (
          <div className="py-8 text-center text-xs text-[#737373]">Loading profiles…</div>
        ) : filteredUsers.length === 0 ? (
          <div className="py-8 text-center text-xs text-[#737373]">
            No profiles found matching &ldquo;{search}&rdquo;
          </div>
        ) : (
          filteredUsers.map((user) => (
            <button
              key={user._id}
              type="button"
              onClick={() => {
                onSelectProfile(user.username);
                onClose();
              }}
              className="w-full flex items-center justify-between px-3 py-2 rounded-[8px] text-left hover:bg-[#1C1C1C] transition-colors group outline-none focus-visible:bg-[#1C1C1C]"
            >
              <div className="flex items-center gap-3 min-w-0">
                <ProfileAvatar name={user.username} size="sm" />
                <span className="font-sans text-sm font-medium text-white capitalize truncate group-hover:text-white">
                  {user.username}
                </span>
              </div>

              <div className="flex items-center gap-1 text-xs font-medium text-[#737373] group-hover:text-white transition-colors">
                <span>Select</span>
                <ChevronRight className="h-3.5 w-3.5 text-[#555] group-hover:text-white" />
              </div>
            </button>
          ))
        )}
      </div>
    </DialogShell>
  );
}
