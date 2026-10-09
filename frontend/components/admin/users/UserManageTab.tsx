"use client";

import React, { useEffect, useState } from "react";
import { KeyRound, LogOut, Shield, ShieldAlert, Sparkles, User as UserIcon } from "lucide-react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useAuth } from "@/components/auth/AuthProvider";
import { CustomTextInput } from "@/components/primitives/CustomTextInput";
import { friendlyAuthError } from "@/components/auth";
import { formatSessionExpiry, relativeTime } from "@/lib/user-analytics";
import type { Id } from "@/convex/_generated/dataModel";
import type { UserDetail } from "./UserOverviewTab";

export function UserManageTab({
  userId,
  detail,
  onActionDone,
  onResetPassword,
  onDelete,
}: {
  userId: string;
  detail: UserDetail;
  onActionDone: (msg: string) => void;
  onResetPassword: (u: { id: string; username: string }) => void;
  onDelete: (u: { id: string; username: string }) => void;
}) {
  const { token } = useAuth();
  const updateMut = useMutation(api.adminUsers.updateUser);
  const clearSpotMut = useMutation(api.adminUsers.clearSpotlight);
  const revokeMut = useMutation(api.adminUsers.revokeSession);
  const revokeOtherMut = useMutation(api.adminUsers.revokeOtherSessions);
  const cleanupMut = useMutation(api.adminUsers.cleanupSessions);

  const [username, setUsername] = useState(detail.profile.username);
  const [role, setRole] = useState<"viewer" | "admin">(detail.profile.role as "viewer" | "admin");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    setUsername(detail.profile.username);
    setRole(detail.profile.role as "viewer" | "admin");
    setError(null);
  }, [detail.profile.username, detail.profile.role, userId]);

  const dirty =
    username.trim().toLowerCase() !== detail.profile.username.toLowerCase() || role !== detail.profile.role;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!token) {
      setError("Session expired. Please sign in again.");
      return;
    }
    setSaving(true);
    try {
      const r = await updateMut({
        authToken: token,
        userId: userId as unknown as Id<"users">,
        username: username.trim().toLowerCase(),
        role,
      });
      onActionDone(r.updated ? `Saved changes for "${detail.profile.username}".` : "No changes to save.");
    } catch (err) {
      setError(friendlyAuthError(err, "Failed to save changes"));
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async () => {
    if (!token) return;
    setBusy("active");
    try {
      await updateMut({
        authToken: token,
        userId: userId as unknown as Id<"users">,
        active: !detail.profile.active,
      });
      onActionDone(detail.profile.active ? `Disabled "${detail.profile.username}".` : `Enabled "${detail.profile.username}".`);
    } catch (e) {
      onActionDone(`Status change failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <form onSubmit={handleSave} className="rounded-[14px] border border-[#222222] bg-[#0F0F0F] p-4 space-y-4">
        <div>
          <p className="font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
            Profile
          </p>
          <p className="mt-0.5 font-sans text-xs text-[#666666]">
            Renames apply everywhere — rails, history and sessions resolve by ID.
          </p>
        </div>
        {error && (
          <div className="flex items-center gap-2 rounded-[8px] border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-400">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        <CustomTextInput
          label="Username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="e.g. viewer"
          autoComplete="off"
          required
        />
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-[#A3A3A3] mb-1.5">
            Account Role
          </label>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                { v: "viewer", icon: <UserIcon className="h-3.5 w-3.5" />, label: "Viewer" },
                { v: "admin", icon: <Shield className="h-3.5 w-3.5" />, label: "Admin" },
              ] as const
            ).map((o) => (
              <button
                key={o.v}
                type="button"
                onClick={() => setRole(o.v)}
                className={`flex items-center justify-center gap-2 rounded-[8px] border py-2 text-xs font-medium transition-all ${
                  role === o.v
                    ? "border-[#E60023] bg-[#E60023]/15 text-white"
                    : "border-[#2E2E2E] bg-[#1A1A1A] text-[#8E8E8E] hover:text-white"
                }`}
              >
                {o.icon}
                <span>{o.label}</span>
              </button>
            ))}
          </div>
          {detail.isSelf && role !== "admin" && (
            <p className="mt-1.5 font-sans text-[11px] text-amber-400">
              You cannot demote your own admin account — this will be blocked.
            </p>
          )}
        </div>
        <div className="flex justify-end border-t border-[#222222] pt-3">
          <button
            type="submit"
            disabled={saving || !dirty}
            className="rounded-[8px] bg-[#E60023] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#CC001F] disabled:opacity-40"
          >
            {saving ? "Saving…" : "Save Changes"}
          </button>
        </div>
      </form>

      <div className="rounded-[14px] border border-[#222222] bg-[#0F0F0F] p-4 space-y-3">
        <p className="font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
          Access
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onResetPassword({ id: userId, username: detail.profile.username })}
            className="flex h-8 items-center gap-1.5 rounded-[8px] border border-[#333333] bg-[#222222] px-3 font-sans text-xs font-medium text-[#CCCCCC] hover:text-white"
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span>Reset Password…</span>
          </button>
          <button
            type="button"
            onClick={() => void toggleActive()}
            disabled={busy === "active"}
            className={`flex h-8 items-center gap-1.5 rounded-[8px] border px-3 font-sans text-xs font-medium disabled:opacity-40 ${
              detail.profile.active
                ? "border-[#333333] text-[#888888] hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300"
                : "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
            }`}
          >
            <span>{detail.profile.active ? "Disable Account" : "Enable Account"}</span>
          </button>
          <button
            type="button"
            disabled={busy === "spot"}
            onClick={() => {
              if (!token) return;
              setBusy("spot");
              clearSpotMut({ authToken: token, userId })
                .then((r) => onActionDone(`Cleared hero rotation (${r.cleared} rows).`))
                .catch((e) => onActionDone(`Clear failed: ${e instanceof Error ? e.message : String(e)}`))
                .finally(() => setBusy(null));
            }}
            className="flex h-8 items-center gap-1.5 rounded-[8px] border border-[#333333] bg-[#222222] px-3 font-sans text-xs font-medium text-[#CCCCCC] hover:text-white disabled:opacity-40"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Reset Hero</span>
          </button>
        </div>
        {detail.isSelf && (
          <p className="font-sans text-[11px] text-[#666666]">
            This is your own session — disable and role changes are blocked for safety.
          </p>
        )}
      </div>

      <div className="rounded-[14px] border border-[#222222] bg-[#0F0F0F] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
            Sessions ({detail.sessions.length})
          </p>
          {detail.sessions.length > 1 && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy === "revokeOther"}
                onClick={() => {
                  if (!token) return;
                  setBusy("revokeOther");
                  revokeOtherMut({ authToken: token, userId })
                    .then((r) => onActionDone(`Revoked ${r.revoked} other active session${r.revoked === 1 ? "" : "s"}.`))
                    .catch((e) => onActionDone(`Revoke failed: ${e instanceof Error ? e.message : String(e)}`))
                    .finally(() => setBusy(null));
                }}
                className="rounded-[6px] border border-red-500/30 bg-red-500/10 px-2.5 py-1 font-sans text-[11px] text-red-300 hover:bg-red-500/20 hover:text-red-200 disabled:opacity-40 transition-colors"
              >
                {busy === "revokeOther" ? "Revoking…" : detail.isSelf ? "Sign out other devices" : "Revoke other sessions"}
              </button>
              <button
                type="button"
                disabled={busy === "cleanup"}
                onClick={() => {
                  if (!token) return;
                  setBusy("cleanup");
                  cleanupMut({ authToken: token, userId })
                    .then((r) => onActionDone(`Cleaned sessions: ${r.expired} expired, ${r.capped} excess removed.`))
                    .catch((e) => onActionDone(`Cleanup failed: ${e instanceof Error ? e.message : String(e)}`))
                    .finally(() => setBusy(null));
                }}
                className="rounded-[6px] border border-[#333333] px-2.5 py-1 font-sans text-[11px] text-[#888888] hover:text-white disabled:opacity-40 transition-colors"
              >
                {busy === "cleanup" ? "Cleaning…" : "Clean up excess"}
              </button>
            </div>
          )}
        </div>
        {detail.sessions.length === 0 ? (
          <p className="mt-2 font-sans text-xs text-[#666666]">No tokens. User is signed out everywhere.</p>
        ) : (
          <div className="mt-2 space-y-2">
            {detail.sessions.map((s) => {
              const isCurrent = Boolean(s.isCurrent || (token && s.tokenPrefix === token.slice(0, 8)));
              return (
                <div key={s._id} className="flex items-center justify-between gap-3 rounded-[8px] border border-[#1E1E1E] bg-[#141414] px-3 py-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="terminal font-sans text-xs text-white">…{s.tokenPrefix}</p>
                      {isCurrent && (
                        <span className="rounded-[4px] bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 font-sans text-[9px] font-medium text-emerald-400">
                          Current Session
                        </span>
                      )}
                    </div>
                    <p className="tnum font-sans text-[10px] text-[#666666]">
                      created {relativeTime(s.createdAt)} · {formatSessionExpiry(s.expiresAt)}
                    </p>
                  </div>
                  {!s.expired && (
                    isCurrent ? (
                      <span className="font-sans text-[10px] uppercase tracking-wider text-[#555555] px-2">
                        Active
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={busy === s._id}
                        onClick={() => {
                          if (!token) return;
                          setBusy(s._id);
                          revokeMut({ authToken: token, sessionId: s._id as unknown as Id<"sessions"> })
                            .then(() => onActionDone("Session revoked. Device will sign out."))
                            .catch((e) => onActionDone(`Revoke failed: ${e instanceof Error ? e.message : String(e)}`))
                            .finally(() => setBusy(null));
                        }}
                        className="flex h-7 items-center gap-1 rounded-[6px] border border-[#333333] px-2.5 font-sans text-[11px] text-[#888888] hover:border-red-500/40 hover:text-red-400 disabled:opacity-40 transition-colors"
                      >
                        <LogOut className="h-3 w-3" />
                        <span>Revoke</span>
                      </button>
                    )
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="rounded-[14px] border border-[#FF4D4D]/40 bg-[#0F0F0F] p-4">
        <p className="font-sans text-xs font-semibold text-white">Delete Account</p>
        <p className="mt-1 font-sans text-[11px] leading-relaxed text-[#A8A8A8]">
          Permanently removes the profile plus watchlist, resume points, history and hero rows. Ask for confirmation first — the preview shows exact counts.
        </p>
        <button
          type="button"
          onClick={() => onDelete({ id: userId, username: detail.profile.username })}
          className="mt-3 flex h-8 items-center rounded-[8px] bg-[#FF4D4D] px-3 font-sans text-xs font-semibold text-white hover:bg-[#D43D3D]"
        >
          Delete “{detail.profile.username}”…
        </button>
      </div>
    </div>
  );
}
