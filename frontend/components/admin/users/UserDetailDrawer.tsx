"use client";

import React, { useState } from "react";
import { History, Bookmark, PlayCircle, Settings2, LayoutGrid, X, Shield, User as UserIcon, Radio, ThumbsUp } from "lucide-react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useAuth } from "@/components/auth/AuthProvider";
import { ProfileAvatar } from "@/components/auth/ProfileAvatar";
import { DialogShell } from "@/components/screenroom/primitives/DialogShell";
import { formatDateYYYYMMDD, relativeTime } from "@/lib/user-analytics";
import { UserOverviewTab } from "./UserOverviewTab";
import { UserContinueTab } from "./UserContinueTab";
import { UserHistoryTab } from "./UserHistoryTab";
import { UserWatchlistTab } from "./UserWatchlistTab";
import { UserLiveTab } from "./UserLiveTab";
import { UserManageTab } from "./UserManageTab";
import { UserTunerTab } from "./UserTunerTab";

type TabId = "overview" | "continue" | "history" | "watchlist" | "taste" | "live" | "manage";

const TABS: Array<{ id: TabId; label: string; icon: React.ReactNode }> = [
  { id: "overview", label: "Overview", icon: <LayoutGrid className="h-3.5 w-3.5" /> },
  { id: "continue", label: "Continue", icon: <PlayCircle className="h-3.5 w-3.5" /> },
  { id: "history", label: "History", icon: <History className="h-3.5 w-3.5" /> },
  { id: "watchlist", label: "Watchlist", icon: <Bookmark className="h-3.5 w-3.5" /> },
  { id: "taste", label: "Taste", icon: <ThumbsUp className="h-3.5 w-3.5" /> },
  { id: "live", label: "Live", icon: <Radio className="h-3.5 w-3.5" /> },
  { id: "manage", label: "Manage", icon: <Settings2 className="h-3.5 w-3.5" /> },
];

interface Props {
  userId: string | null;
  onClose: () => void;
  onResetPassword: (u: { id: string; username: string }) => void;
  onDelete: (u: { id: string; username: string }) => void;
  onActionDone: (msg: string) => void;
}

export function UserDetailDrawer({ userId, onClose, onResetPassword, onDelete, onActionDone }: Props) {
  const { token } = useAuth();
  const [tab, setTab] = useState<TabId>("overview");
  const detail = useQuery(
    api.adminUsers.detail,
    token && userId ? { authToken: token, userId } : "skip",
  );
  const tunerVotes = useQuery(
    api.tuner.listByUser,
    userId ? { userId } : "skip",
  );

  const open = Boolean(userId);
  const profile = detail?.profile;

  return (
    <DialogShell
      open={open}
      labelledBy="user-detail-title"
      width="xl"
      onClose={onClose}
      className="h-[82vh] max-h-[90vh] p-0 overflow-hidden"
    >
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex items-start justify-between gap-4 px-6 py-5 sm:px-8">
          <div className="flex min-w-0 items-center gap-3.5">
            {profile ? (
              <ProfileAvatar name={profile.username} size="md" />
            ) : (
              <div className="h-12 w-12 shrink-0 rounded-[6px] border border-[#262626] bg-[#1E1E1E] animate-pulse" />
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="user-detail-title" className="truncate text-xl font-bold tracking-tight text-white capitalize">
                  {profile?.username ?? "Loading…"}
                </h2>
                {profile?.role === "admin" ? (
                  <span className="inline-flex items-center gap-1 rounded-[6px] border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[11px] font-medium text-red-400">
                    <Shield className="h-3 w-3" /> Admin
                  </span>
                ) : profile ? (
                  <span className="inline-flex items-center gap-1 rounded-[6px] border border-[#333333] bg-[#222222] px-2 py-0.5 text-[11px] font-medium text-[#A8A8A8]">
                    <UserIcon className="h-3 w-3" /> Viewer
                  </span>
                ) : null}
                {profile && !profile.active && (
                  <span className="inline-flex items-center gap-1 rounded-[6px] border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-400">
                    Disabled
                  </span>
                )}
              </div>
              <p className="tnum mt-0.5 truncate font-sans text-xs text-[#8E8E8E]">
                {profile
                  ? `Active ${relativeTime(profile.lastActiveAt ?? profile.updatedAt)} · Joined ${formatDateYYYYMMDD(profile.createdAt)} · ${detail?.counts.completed ?? 0} watched · ${detail?.counts.watchlist ?? 0} queued · ${detail?.counts.resuming ?? 0} resume`
                  : "Resolving watch state…"}
              </p>
              {profile && (
                <p className="tnum truncate font-mono text-[10px] text-[#666666] select-all">
                  User ID: {String(profile._id)}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close user detail"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] border border-[#2C2C2C] bg-[#1A1A1A] text-[#A3A3A3] hover:border-[#383838] hover:bg-[#222222] hover:text-white transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-6 sm:px-8">
          <div className="inline-flex h-10 items-center rounded-[12px] border border-[#2C2C2C] bg-[#121212] p-1 gap-1 shadow-sm">
            {TABS.map((t) => {
              const active = tab === t.id;
              let count: number | null = null;
              if (t.id === "continue") count = detail?.counts.resuming ?? null;
              if (t.id === "history") count = detail?.counts.completed ?? null;
              if (t.id === "watchlist") count = detail?.counts.watchlist ?? null;
              if (t.id === "taste") count = tunerVotes?.length ?? null;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`flex h-full items-center gap-1.5 justify-center rounded-[8px] px-3.5 font-sans text-xs transition-all duration-150 ${
                    active
                      ? "bg-[#282828] font-semibold text-white shadow-sm"
                      : "font-medium text-[#888888] hover:text-white hover:bg-white/[0.04]"
                  }`}
                >
                  {t.icon}
                  <span>{t.label}</span>
                  {count !== null && (
                    <span className="tnum rounded-[4px] bg-white/10 px-1.5 py-0.5 text-[10px] text-white/80">
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="scrollbar-none flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-5 sm:px-8 bg-[#141414] mt-4">
          {detail === undefined || !profile || !userId ? (
            <div className="space-y-3" aria-label="Loading user detail">
              <div className="sr-skeleton h-16 w-full" />
              <div className="sr-skeleton h-24 w-full" />
              <div className="sr-skeleton h-24 w-full" />
            </div>
          ) : (
            <>
              {tab === "overview" && <UserOverviewTab detail={detail} />}
              {tab === "continue" && <UserContinueTab userId={userId} detail={detail} onActionDone={onActionDone} />}
              {tab === "history" && <UserHistoryTab userId={userId} detail={detail} onActionDone={onActionDone} />}
              {tab === "watchlist" && <UserWatchlistTab userId={userId} detail={detail} onActionDone={onActionDone} />}
              {tab === "taste" && userId && <UserTunerTab userId={userId} />}
              {tab === "live" && userId && <UserLiveTab userId={userId} />}
              {tab === "manage" && (
                <UserManageTab
                  userId={userId}
                  detail={detail}
                  onActionDone={onActionDone}
                  onResetPassword={onResetPassword}
                  onDelete={onDelete}
                />
              )}
            </>
          )}
        </div>
      </div>
    </DialogShell>
  );
}
