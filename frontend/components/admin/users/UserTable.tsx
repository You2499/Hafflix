"use client";

import React from "react";
import { Info, KeyRound, Shield, Trash2, User, UserCheck, UserX } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import { ProfileAvatar } from "@/components/auth/ProfileAvatar";
import { formatDateYYYYMMDD, relativeTime } from "@/lib/user-analytics";

export type UserTableRow = {
  _id: string;
  username: string;
  role: "admin" | "viewer";
  createdAt: number;
  updatedAt: number;
  lastActiveAt?: number;
  activityCount?: number;
  active: boolean;
};

interface Props {
  users: UserTableRow[];
  countsByUser: Record<string, { watchlist: number; resuming: number; completed: number }>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onReset: (u: { id: Id<"users">; username: string }) => void;
  onToggleActive: (id: Id<"users">) => void;
  onDelete: (u: { id: Id<"users">; username: string }) => void;
}

export function UserTable({ users, countsByUser, selectedId, onSelect, onReset, onToggleActive, onDelete }: Props) {
  return (
    <div className="overflow-x-auto rounded-[14px] border border-[#222222] bg-[#161616]">
      <table className="w-full min-w-[880px] text-left font-sans text-[13px]">
        <thead>
          <tr className="h-9 border-b border-[#222222] font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
            <th className="px-4 font-medium">User Profile</th>
            <th className="px-4 font-medium">Role</th>
            <th className="px-4 font-medium">Status</th>
            <th className="px-4 font-medium">Last Active</th>
            <th className="px-4 font-medium">Activity</th>
            <th className="px-4 font-medium">Library</th>
            <th className="px-4 font-medium">Created</th>
            <th className="px-4 text-right font-medium">Actions</th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => {
            const counts = countsByUser[String(u._id)] ?? { watchlist: 0, resuming: 0, completed: 0 };
            const selected = selectedId === String(u._id);
            return (
              <tr
                key={String(u._id)}
                onClick={() => onSelect(String(u._id))}
                className={`h-14 cursor-pointer border-b border-[#1A1A1A] transition-colors duration-150 ease-out last:border-0 hover:bg-[#222222]/40 ${
                  selected ? "bg-[#222222]/60" : ""
                }`}
              >
                <td className="px-4">
                  <div className="flex items-center gap-3">
                    <ProfileAvatar name={u.username} size="sm" />
                    <div className="min-w-0">
                      <p className="truncate font-sans text-[13px] font-medium text-white capitalize">
                        {u.username}
                      </p>
                      <p className="tnum font-mono text-[10px] text-[#888888] select-all whitespace-nowrap">
                        <span className="font-sans font-medium text-[#666666]">User ID: </span>
                        {String(u._id)}
                      </p>
                    </div>
                  </div>
                </td>

                <td className="px-4">
                  {u.role === "admin" ? (
                    <span className="inline-flex items-center gap-1 rounded-[6px] border border-red-500/30 bg-red-500/10 px-2.5 py-0.5 text-[11px] font-medium text-red-400">
                      <Shield className="h-3 w-3" />
                      Admin
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-[6px] border border-[#333333] bg-[#222222] px-2.5 py-0.5 text-[11px] font-medium text-[#A8A8A8]">
                      <User className="h-3 w-3" />
                      Viewer
                    </span>
                  )}
                </td>

                <td className="px-4">
                  {u.active ? (
                    <span className="inline-flex items-center gap-1 rounded-[6px] border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-400">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      Active
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-[6px] border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-400">
                      <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                      Disabled
                    </span>
                  )}
                </td>

                <td className="px-4">
                  <p className="tnum font-sans text-xs text-[#A8A8A8]">{relativeTime(u.lastActiveAt ?? u.updatedAt ?? u.createdAt)}</p>
                  <p className="tnum font-sans text-[10px] text-[#666666]">{formatDateYYYYMMDD(u.lastActiveAt)}</p>
                </td>

                <td className="tnum px-4 font-sans text-xs text-[#A8A8A8]">
                  {(u.activityCount ?? 0).toLocaleString()}
                </td>

                <td className="px-4">
                  <p className="tnum font-sans text-[11px] leading-relaxed text-[#A8A8A8]">
                    {counts.completed} watched · {counts.watchlist} queued · {counts.resuming} resume
                  </p>
                </td>

                <td className="tnum px-4 font-mono text-xs text-[#888888]">
                  {formatDateYYYYMMDD(u.createdAt)}
                </td>

                <td className="px-4" onClick={(e) => e.stopPropagation()}>
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => onSelect(String(u._id))}
                      title="Inspect user"
                      aria-label={`Inspect user ${u.username}`}
                      className={`sr-focusable flex h-7 w-7 items-center justify-center rounded-[6px] border transition-colors ${
                        selected
                          ? "border-white/40 bg-white/10 text-white"
                          : "border-[#333333] text-[#888888] hover:border-[#555] hover:bg-[#2A2A2A] hover:text-white"
                      }`}
                    >
                      <Info className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onReset({ id: u._id as Id<"users">, username: u.username })}
                      className="sr-focusable flex h-7 items-center gap-1 rounded-[6px] border border-[#333333] bg-[#222222] px-2.5 font-sans text-xs font-medium text-[#CCCCCC] transition-colors hover:border-[#555] hover:bg-[#2A2A2A] hover:text-white"
                    >
                      <KeyRound className="h-3 w-3" />
                      <span>Reset</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleActive(u._id as Id<"users">)}
                      className={`sr-focusable flex h-7 items-center gap-1 rounded-[6px] border px-2.5 font-sans text-xs font-medium transition-colors ${
                        u.active
                          ? "border-[#333333] text-[#888888] hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300"
                          : "border-emerald-500/40 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20"
                      }`}
                    >
                      {u.active ? (
                        <>
                          <UserX className="h-3 w-3" />
                          <span>Disable</span>
                        </>
                      ) : (
                        <>
                          <UserCheck className="h-3 w-3" />
                          <span>Enable</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete({ id: u._id as Id<"users">, username: u.username })}
                      className="sr-focusable flex h-7 w-7 items-center justify-center rounded-[6px] border border-[#333333] text-[#888888] transition-colors hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-400"
                      aria-label={`Delete user ${u.username}`}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
