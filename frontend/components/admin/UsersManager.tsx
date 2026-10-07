"use client";

import React, { useState } from "react";
import {
  CheckCircle2,
  KeyRound,
  Shield,
  ShieldAlert,
  Trash2,
  User,
  UserCheck,
  UserPlus,
  UserX,
  X,
} from "lucide-react";
import { useQuery, useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useAuth } from "@/components/auth/AuthProvider";
import { ProfileAvatar } from "@/components/auth/ProfileAvatar";
import { friendlyAuthError } from "@/components/auth";
import { CustomTextInput } from "../primitives/CustomTextInput";
import { CustomPasswordInput } from "../primitives/CustomPasswordInput";
import { PasswordStrengthMeter } from "../primitives/PasswordStrengthMeter";
import { ConfirmationModal } from "./ConfirmationModal";
import { SkeletonTable } from "@/components/primitives/Skeleton";

export function UsersManager() {
  const users = useQuery(api.users.list);
  const { token } = useAuth();
  const createUserMutation = useMutation(api.users.create);
  const adminResetPasswordMutation = useMutation(api.users.adminResetPassword);
  const toggleActiveMutation = useMutation(api.users.toggleActive);
  const deleteUserMutation = useMutation(api.users.deleteUser);

  // Create User Drawer State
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
      if (!token) throw new Error("Session expired. Please sign in again.");
      await createUserMutation({
        authToken: token,
        username: trimmed,
        password,
        role,
      });
      setCreateSuccess(`User "${trimmed}" created successfully.`);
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
      await toggleActiveMutation({ authToken: token, userId });
    } catch (err: unknown) {
      console.error("Failed to toggle user status:", err);
    }
  };

  const handleDeleteUser = async () => {
    if (!userToDelete) return;
    setDeleteLoading(true);
    try {
      if (!token) throw new Error("Session expired. Please sign in again.");
      await deleteUserMutation({ authToken: token, userId: userToDelete.id });
      setUserToDelete(null);
    } catch (err: unknown) {
      console.error("Failed to delete user:", err);
    } finally {
      setDeleteLoading(false);
    }
  };

  return (
    <div className="space-y-4 font-sans">
      {/* Top Header & Action Bar */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="font-sans text-sm font-semibold text-white">
            User Directory
          </span>
          {users && (
            <span className="tnum font-sans text-xs text-[#888888]">
              {users.length} {users.length === 1 ? "account" : "accounts"}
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

      {/* Unified Admin Table */}
      {users === undefined ? (
        <SkeletonTable rows={4} label="Loading users" />
      ) : users.length === 0 ? (
        <div className="rounded-[14px] border border-[#222222] bg-[#161616] p-12 text-center font-sans text-sm text-[#888888]">
          <p className="mb-3">No viewer accounts created yet.</p>
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="rounded-[8px] bg-white px-3 py-1.5 text-xs font-semibold text-black hover:bg-[#E8E8E8] transition-colors"
          >
            Create first account
          </button>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-[14px] border border-[#222222] bg-[#161616]">
          <table className="w-full min-w-[700px] text-left font-sans text-[13px]">
            <thead>
              <tr className="h-9 border-b border-[#222222] font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
                <th className="px-4 font-medium">User Profile</th>
                <th className="px-4 font-medium">Role</th>
                <th className="px-4 font-medium">Status</th>
                <th className="px-4 font-medium">Created</th>
                <th className="px-4 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr
                  key={u._id}
                  className="h-14 border-b border-[#1A1A1A] transition-colors duration-150 ease-out last:border-0 hover:bg-[#222222]/40"
                >
                  {/* User Profile Avatar & Name */}
                  <td className="px-4">
                    <div className="flex items-center gap-3">
                      <ProfileAvatar name={u.username} size="sm" />
                      <div className="min-w-0">
                        <p className="truncate font-sans text-[13px] font-medium text-white capitalize">
                          {u.username}
                        </p>
                        <p className="tnum font-mono text-[10px] text-[#888888] select-all whitespace-nowrap">
                          <span className="font-sans font-medium text-[#666666]">User ID: </span>{u._id}
                        </p>
                      </div>
                    </div>
                  </td>

                  {/* Role Badge */}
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

                  {/* Status Badge */}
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

                  {/* Created Date */}
                  <td className="tnum px-4 font-mono text-xs text-[#888888]">
                    {new Date(u.createdAt).toISOString().slice(0, 10)}
                  </td>

                  {/* Actions */}
                  <td className="px-4">
                    <div className="flex items-center justify-end gap-1.5">
                      {/* Reset Password */}
                      <button
                        type="button"
                        onClick={() => {
                          setUserToReset({ id: u._id, username: u.username });
                          setResetPassword("");
                          setResetError(null);
                          setResetSuccess(null);
                        }}
                        className="sr-focusable flex h-7 items-center gap-1 rounded-[6px] border border-[#333333] bg-[#222222] px-2.5 font-sans text-xs font-medium text-[#CCCCCC] transition-colors hover:border-[#555] hover:bg-[#2A2A2A] hover:text-white"
                      >
                        <KeyRound className="h-3 w-3" />
                        <span>Reset</span>
                      </button>

                      {/* Toggle Active/Disabled */}
                      <button
                        type="button"
                        onClick={() => handleToggleActive(u._id)}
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

                      {/* Delete */}
                      <button
                        type="button"
                        onClick={() => setUserToDelete({ id: u._id, username: u.username })}
                        className="sr-focusable flex h-7 w-7 items-center justify-center rounded-[6px] border border-[#333333] text-[#888888] transition-colors hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-400"
                        aria-label={`Delete user ${u.username}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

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

      {/* Delete User Confirmation Modal */}
      <ConfirmationModal
        isOpen={Boolean(userToDelete)}
        title={`Delete user "${userToDelete?.username}"?`}
        description="This will permanently delete this account. Watchlist and viewing progress for this user will be removed."
        confirmLabel="Delete Account"
        variant="danger"
        isLoading={deleteLoading}
        onConfirm={handleDeleteUser}
        onCancel={() => setUserToDelete(null)}
      />
    </div>
  );
}
