"use client";

import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Shield,
  ShieldAlert,
  User,
  UserPlus,
  X,
} from "lucide-react";
import { useQuery, useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useAuth } from "@/components/auth/AuthProvider";
import { friendlyAuthError } from "@/components/auth";
import { CustomTextInput } from "../primitives/CustomTextInput";
import { CustomPasswordInput } from "../primitives/CustomPasswordInput";
import { PasswordStrengthMeter } from "../primitives/PasswordStrengthMeter";
import { ConfirmationModal } from "./ConfirmationModal";
import { SkeletonTable } from "@/components/primitives/Skeleton";
import { UserOverviewHero } from "./users/UserOverviewHero";
import { UserToolbar } from "./users/UserToolbar";
import { UserTable } from "./users/UserTable";
import { UserDetailDrawer } from "./users/UserDetailDrawer";
import {
  filterUsers,
  sortUsers,
  type UserSortKey,
} from "@/lib/user-analytics";

export function UsersManager() {
  const { token, liveUser } = useAuth();
  // Open directory check for first-run bootstrap only. The hub itself reads
  // the gated adminUsers.adminList so viewer tokens cannot enumerate accounts.
  const directory = useQuery(api.users.list);
  const adminUsers = useQuery(
    api.adminUsers.adminList,
    token ? { authToken: token } : "skip",
  );
  const overview = useQuery(
    api.adminUsers.overview,
    token ? { authToken: token } : "skip",
  );
  const countsByUser = useQuery(
    api.adminUsers.countsByUser,
    token ? { authToken: token } : "skip",
  );

  const createUserMutation = useMutation(api.users.create);
  const adminResetPasswordMutation = useMutation(api.users.adminResetPassword);
  const updateUserMutation = useMutation(api.adminUsers.updateUser);
  const deleteUserMutation = useMutation(api.users.deleteUser);

  // Toolbar + selection state
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "DISABLED">("ALL");
  const [roleFilter, setRoleFilter] = useState<"ALL" | "admin" | "viewer">("ALL");
  const [sort, setSort] = useState<UserSortKey>("newest");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{
    type: "success" | "error" | "info";
    text: string;
  } | null>(null);

  // Create User Modal State
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [username, setUsername] = useState("");
  const [role, setRole] = useState<"viewer" | "admin">("viewer");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [createLoading, setCreateLoading] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createSuccess, setCreateSuccess] = useState<string | null>(null);

  // Reset Password Modal State
  const [userToReset, setUserToReset] = useState<{ id: Id<"users">; username: string } | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [resetLoading, setResetLoading] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetSuccess, setResetSuccess] = useState<string | null>(null);

  // Delete User Confirmation State
  const [userToDelete, setUserToDelete] = useState<{ id: Id<"users">; username: string } | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const deletePreview = useQuery(
    api.adminUsers.deletePreview,
    token && userToDelete ? { authToken: token, userId: String(userToDelete.id) } : "skip",
  );

  const isBootstrap = directory !== undefined && directory.length === 0;
  const users = useMemo(() => {
    if (adminUsers) return adminUsers;
    if (isBootstrap) return [];
    return undefined;
  }, [adminUsers, isBootstrap]);

  const watchedCountByUser = useMemo(() => {
    const out: Record<string, number> = {};
    if (countsByUser) {
      for (const [k, v] of Object.entries(countsByUser)) out[k] = v.completed;
    }
    return out;
  }, [countsByUser]);

  const filtered = useMemo(() => {
    if (!users) return undefined;
    const rows = users.map((u) => ({ ...u, _id: String(u._id) }));
    return sortUsers(
      filterUsers(rows as never, searchQuery, statusFilter, roleFilter) as never,
      sort,
      watchedCountByUser,
    ) as unknown as typeof rows;
  }, [users, searchQuery, statusFilter, roleFilter, sort, watchedCountByUser]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    setCreateSuccess(null);

    const trimmed = username.trim().toLowerCase();
    if (trimmed.length < 3) {
      setCreateError("Username must be at least 3 characters long");
      return;
    }

    if (password.length < 8) {
      setCreateError("Password must be at least 8 characters long");
      return;
    }

    if (password !== confirmPassword) {
      setCreateError("Passwords do not match");
      return;
    }

    setCreateLoading(true);
    try {
      // Bootstrap allows null token only when the directory is empty —
      // the server enforces first-account-must-be-admin there.
      if (!token && !isBootstrap) throw new Error("Session expired. Please sign in again.");
      await createUserMutation({
        authToken: token ?? undefined,
        username: trimmed,
        password,
        role,
      });
      setCreateSuccess(`User "${trimmed}" created successfully.`);
      setStatusMessage({ type: "success", text: `User "${trimmed}" created successfully.` });
      setUsername("");
      setPassword("");
      setConfirmPassword("");
      setShowCreateModal(false);
    } catch (err: unknown) {
      setCreateError(friendlyAuthError(err, "Failed to create user"));
    } finally {
      setCreateLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userToReset) return;
    setResetError(null);

    if (resetPassword.length < 8) {
      setResetError("New password must be at least 8 characters long");
      return;
    }

    setResetLoading(true);
    try {
      if (!token) throw new Error("Session expired. Please sign in again.");
      await adminResetPasswordMutation({
        authToken: token,
        userId: userToReset.id,
        newPassword: resetPassword,
      });
      setResetSuccess(`Password for "${userToReset.username}" reset successfully.`);
      setStatusMessage({ type: "success", text: `Password for "${userToReset.username}" reset.` });
      setResetPassword("");
      setTimeout(() => {
        setUserToReset(null);
        setResetSuccess(null);
      }, 1200);
    } catch (err: unknown) {
      setResetError(friendlyAuthError(err, "Failed to reset password"));
    } finally {
      setResetLoading(false);
    }
  };

  const handleToggleActive = async (userId: Id<"users">) => {
    try {
      if (!token) throw new Error("Session expired. Please sign in again.");
      const target = users?.find((u) => String(u._id) === String(userId));
      await updateUserMutation({
        authToken: token,
        userId,
        active: target ? !target.active : undefined,
      });
      setStatusMessage({
        type: "success",
        text: target?.active ? `Disabled "${target.username}".` : `Enabled "${target?.username ?? "user"}".`,
      });
    } catch (err: unknown) {
      setStatusMessage({
        type: "error",
        text: friendlyAuthError(err, "Failed to change status"),
      });
    }
  };

  const handleDeleteUser = async () => {
    if (!userToDelete) return;
    if (liveUser && String(liveUser.userId) === String(userToDelete.id)) {
      setStatusMessage({ type: "error", text: "You cannot delete your own account." });
      return;
    }
    setDeleteLoading(true);
    try {
      if (!token) throw new Error("Session expired. Please sign in again.");
      await deleteUserMutation({ authToken: token, userId: userToDelete.id });
      setStatusMessage({ type: "success", text: `Deleted "${userToDelete.username}".` });
      if (selectedId === String(userToDelete.id)) setSelectedId(null);
      setUserToDelete(null);
    } catch (err: unknown) {
      setStatusMessage({
        type: "error",
        text: friendlyAuthError(err, "Failed to delete user"),
      });
    } finally {
      setDeleteLoading(false);
    }
  };

  const openResetFromId = (u: { id: string; username: string }) => {
    setUserToReset({ id: u.id as Id<"users">, username: u.username });
    setResetPassword("");
    setResetError(null);
    setResetSuccess(null);
  };

  const openDeleteFromId = (u: { id: string; username: string }) => {
    setUserToDelete({ id: u.id as Id<"users">, username: u.username });
  };

  return (
    <div className="space-y-4 font-sans">
      {statusMessage && (
        <div
          role="status"
          className={`flex items-start gap-3 rounded-[14px] border p-4 font-sans text-[13px] ${
            statusMessage.type === "success"
              ? "border-[#33D17A]/35 bg-[#33D17A]/10 text-white"
              : statusMessage.type === "error"
                ? "border-[#FF4D4D]/40 bg-[#FF4D4D]/10 text-white"
                : "border-[#222222] bg-[#181818] text-[#A8A8A8]"
          }`}
        >
          {statusMessage.type === "success" ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#33D17A]" />
          ) : (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#FF5C5C]" />
          )}
          <div className="flex-1">{statusMessage.text}</div>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            aria-label="Dismiss"
            className="sr-focusable rounded-[6px] p-1 text-[#888888] transition-colors duration-150 ease-out hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {!isBootstrap && (
        <UserOverviewHero
          data={overview ?? null}
          isLoading={overview === undefined}
          onRefresh={() => setStatusMessage({ type: "info", text: "Watch state is live — no refresh needed." })}
        />
      )}

      {/* Top Header & Action Bar */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="font-sans text-sm font-semibold text-white">
            User Directory
          </span>
          {filtered && (
            <span className="tnum font-sans text-xs text-[#888888]">
              {filtered.length} {filtered.length === 1 ? "account" : "accounts"}
              {searchQuery || statusFilter !== "ALL" || roleFilter !== "ALL"
                ? ` (filtered from ${users?.length ?? 0})`
                : ""}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            setShowCreateModal(true);
            setCreateError(null);
            setCreateSuccess(null);
          }}
          className="sr-focusable flex h-8 items-center gap-1.5 rounded-[8px] bg-[#E60023] px-3 font-sans text-xs font-semibold text-white transition-colors duration-150 ease-out hover:bg-[#CC001F]"
        >
          <UserPlus className="h-3.5 w-3.5" />
          <span>Create User</span>
        </button>
      </div>

      {createSuccess && (
        <div className="flex items-center gap-2 rounded-[8px] border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 font-sans text-xs text-emerald-400">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{createSuccess}</span>
        </div>
      )}

      {!isBootstrap && (
        <UserToolbar
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          statusFilter={statusFilter}
          onStatusChange={setStatusFilter}
          roleFilter={roleFilter}
          onRoleChange={setRoleFilter}
          sort={sort}
          onSortChange={setSort}
        />
      )}

      {/* Directory Table */}
      {filtered === undefined ? (
        <SkeletonTable rows={4} label="Loading users" />
      ) : filtered.length === 0 ? (
        <div className="rounded-[14px] border border-[#222222] bg-[#161616] p-12 text-center font-sans text-sm text-[#888888]">
          <p className="mb-3">
            {searchQuery || statusFilter !== "ALL" || roleFilter !== "ALL"
              ? "No accounts matching search."
              : "No viewer accounts created yet."}
          </p>
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="rounded-[8px] bg-white px-3 py-1.5 text-xs font-semibold text-black hover:bg-[#E8E8E8] transition-colors"
          >
            Create first account
          </button>
        </div>
      ) : (
        <UserTable
          users={filtered as never}
          countsByUser={(countsByUser as Record<string, { watchlist: number; resuming: number; completed: number }>) ?? {}}
          selectedId={selectedId}
          onSelect={(id) => setSelectedId(id)}
          onReset={(u) => {
            setUserToReset(u);
            setResetPassword("");
            setResetError(null);
            setResetSuccess(null);
          }}
          onToggleActive={handleToggleActive}
          onDelete={(u) => setUserToDelete(u)}
        />
      )}

      <UserDetailDrawer
        userId={selectedId}
        onClose={() => setSelectedId(null)}
        onResetPassword={openResetFromId}
        onDelete={openDeleteFromId}
        onActionDone={(msg) => setStatusMessage({ type: "success", text: msg })}
      />

      {/* Create User Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-in fade-in duration-150">
          <div className="relative w-full max-w-md rounded-[16px] border border-[#262626] bg-[#141414] p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#222222] pb-4 mb-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-[8px] bg-[#E60023]/15 text-[#E60023]">
                  <UserPlus className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-white">Create New User</h3>
                  <p className="text-[11px] text-[#888888]">Add a viewer or administrator account</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="flex h-8 w-8 items-center justify-center rounded-[8px] border border-[#2C2C2C] bg-[#1A1A1A] text-[#888888] hover:border-[#383838] hover:bg-[#222222] hover:text-white transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateUser} className="space-y-4">
              {createError && (
                <div className="flex items-center gap-2 rounded-[8px] border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-400">
                  <ShieldAlert className="h-4 w-4 shrink-0" />
                  <span>{createError}</span>
                </div>
              )}

              <CustomTextInput
                label="Username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="e.g. gagan or viewer"
                autoComplete="off"
                required
              />

              {/* Role Toggle Selector */}
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-[#A3A3A3] mb-1.5">
                  Account Role
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setRole("viewer")}
                    className={`flex items-center justify-center gap-2 rounded-[8px] border py-2 text-xs font-medium transition-all ${
                      role === "viewer"
                        ? "border-[#E60023] bg-[#E60023]/15 text-white"
                        : "border-[#2E2E2E] bg-[#1A1A1A] text-[#8E8E8E] hover:text-white"
                    }`}
                  >
                    <User className="h-3.5 w-3.5" />
                    <span>Viewer</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRole("admin")}
                    className={`flex items-center justify-center gap-2 rounded-[8px] border py-2 text-xs font-medium transition-all ${
                      role === "admin"
                        ? "border-[#E60023] bg-[#E60023]/15 text-white"
                        : "border-[#2E2E2E] bg-[#1A1A1A] text-[#8E8E8E] hover:text-white"
                    }`}
                  >
                    <Shield className="h-3.5 w-3.5" />
                    <span>Admin</span>
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <CustomPasswordInput
                  label="Password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  required
                />
                <PasswordStrengthMeter password={password} />
              </div>

              <CustomPasswordInput
                label="Confirm Password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Confirm password"
                required
              />

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#222222]">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="rounded-[8px] border border-[#333333] px-3.5 py-1.5 text-xs font-medium text-[#888888] hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createLoading}
                  className="rounded-[8px] bg-[#E60023] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#CC001F] disabled:opacity-50"
                >
                  {createLoading ? "Creating…" : "Create User"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reset Password Modal */}
      {userToReset && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-in fade-in duration-150">
          <div className="relative w-full max-w-sm rounded-[16px] border border-[#262626] bg-[#141414] p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#222222] pb-4 mb-4">
              <h3 className="text-sm font-semibold text-white">
                Reset Password: <span className="text-[#E60023] capitalize">{userToReset.username}</span>
              </h3>
              <button
                type="button"
                onClick={() => setUserToReset(null)}
                className="flex h-8 w-8 items-center justify-center rounded-[8px] border border-[#2C2C2C] bg-[#1A1A1A] text-[#888888] hover:border-[#383838] hover:bg-[#222222] hover:text-white transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleResetPassword} className="space-y-4">
              {resetSuccess && (
                <div className="flex items-center gap-2 rounded-[8px] border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-400">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>{resetSuccess}</span>
                </div>
              )}

              {resetError && (
                <div className="flex items-center gap-2 rounded-[8px] border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-400">
                  <ShieldAlert className="h-4 w-4 shrink-0" />
                  <span>{resetError}</span>
                </div>
              )}

              <div className="space-y-2">
                <CustomPasswordInput
                  label="New Password"
                  value={resetPassword}
                  onChange={(e) => setResetPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  autoFocus
                  required
                />
                <PasswordStrengthMeter password={resetPassword} />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#222222]">
                <button
                  type="button"
                  onClick={() => setUserToReset(null)}
                  className="rounded-[8px] border border-[#333333] px-3.5 py-1.5 text-xs font-medium text-[#888888] hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={resetLoading}
                  className="rounded-[8px] bg-[#E60023] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#CC001F] disabled:opacity-50"
                >
                  {resetLoading ? "Saving…" : "Save Password"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete User Confirmation Modal with cascade preview */}
      <ConfirmationModal
        isOpen={Boolean(userToDelete)}
        title={`Delete user "${userToDelete?.username}"?`}
        description={
          deletePreview
            ? `Permanently deletes this account plus ${deletePreview.history} completed, ${deletePreview.watchlist} queued, ${deletePreview.continueWatching} resume rows, ${deletePreview.sessions} sessions and ${deletePreview.spotlight} hero rows.`
            : "This will permanently delete this account. Watchlist and viewing progress for this user will be removed."
        }
        details={userToDelete ? `User ID: ${String(userToDelete.id)}` : undefined}
        confirmLabel="Delete Account"
        variant="danger"
        isLoading={deleteLoading}
        onConfirm={handleDeleteUser}
        onCancel={() => setUserToDelete(null)}
      />
    </div>
  );
}
