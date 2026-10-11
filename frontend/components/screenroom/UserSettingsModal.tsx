"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { AlertCircle, CheckCircle2, User, KeyRound, Loader2, Shield, ShieldAlert, X } from "lucide-react";
import { useMutation, useConvex } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useAuth, friendlyAuthError } from "@/components/auth";
import { getAvatarInitial } from "@/components/auth/ProfileAvatar";
import { DialogShell } from "./primitives/DialogShell";
import { CustomTextInput } from "../primitives/CustomTextInput";
import { CustomPasswordInput } from "../primitives/CustomPasswordInput";
import { PasswordStrengthMeter } from "../primitives/PasswordStrengthMeter";

interface UserSettingsModalProps {
  open: boolean;
  onClose: () => void;
}

export function UserSettingsModal({ open, onClose }: UserSettingsModalProps) {
  const { session, liveUser, token, updateSession } = useAuth();
  const [username, setUsername] = useState(session?.username ?? "");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  // Real-time username availability check state
  const [usernameStatus, setUsernameStatus] = useState<{
    checking: boolean;
    available?: boolean;
    message?: string;
  }>({ checking: false });

  const convex = useConvex();
  const updateAccountMutation = useMutation(api.users.updateAccount);

  // Sync state whenever dialog opens or session updates
  useEffect(() => {
    if (open && session?.username) {
      setUsername(session.username);
      setUsernameStatus({ checking: false });
      setNewPassword("");
      setConfirmPassword("");
      setError(null);
      setSuccess(false);
    }
  }, [open, session?.username]);

  // Debounced username availability lookup (matches Auth screen SignUpForm)
  useEffect(() => {
    const trimmed = username.trim().toLowerCase();
    const current = (session?.username ?? "").trim().toLowerCase();

    // If unchanged, empty, or too short, reset status
    if (!trimmed || trimmed.length < 3 || trimmed === current) {
      setUsernameStatus({ checking: false });
      return;
    }

    if (trimmed.length > 20) {
      setUsernameStatus({
        checking: false,
        available: false,
        message: "Cannot exceed 20 characters",
      });
      return;
    }

    if (!/^[a-zA-Z0-9_]+$/.test(trimmed)) {
      setUsernameStatus({
        checking: false,
        available: false,
        message: "Only letters, numbers, and underscores allowed",
      });
      return;
    }

    let active = true;
    setUsernameStatus({ checking: true });

    const timer = setTimeout(async () => {
      try {
        const res = await convex.query(api.users.checkUsernameAvailable, {
          username: trimmed,
        });
        if (!active) return;
        setUsernameStatus({
          checking: false,
          available: res.available,
          message: res.reason,
        });
      } catch {
        if (!active) return;
        setUsernameStatus({ checking: false });
      }
    }, 300);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [username, session?.username, convex]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(false);

    const cleanUsername = username.trim().toLowerCase();
    const currentUsername = (session?.username ?? "").trim().toLowerCase();
    const isUsernameChanged = cleanUsername !== currentUsername;

    if (!cleanUsername || cleanUsername.length < 3) {
      setError("Username must be at least 3 characters long");
      return;
    }
    if (cleanUsername.length > 20) {
      setError("Username cannot exceed 20 characters");
      return;
    }
    if (!/^[a-zA-Z0-9_]+$/.test(cleanUsername)) {
      setError("Username may only contain letters, numbers, and underscores");
      return;
    }

    if (isUsernameChanged && usernameStatus.available === false) {
      setError(usernameStatus.message || "Username is not available");
      return;
    }

    if (newPassword) {
      if (newPassword.length < 8) {
        setError("New password must be at least 8 characters long");
        return;
      }
      if (newPassword !== confirmPassword) {
        setError("New passwords do not match");
        return;
      }
    }

    setLoading(true);
    try {
      if (!token) throw new Error("Session expired. Please sign in again.");
      const result = await updateAccountMutation({
        authToken: token,
        newUsername: cleanUsername,
        newPassword: newPassword || undefined,
      });

      if (result.success) {
        updateSession({ username: result.username });
        setSuccess(true);
        setNewPassword("");
        setConfirmPassword("");
        setUsernameStatus({ checking: false });
      }
    } catch (err: unknown) {
      setError(friendlyAuthError(err, "Failed to update profile. Please try again."));
    } finally {
      setLoading(false);
    }
  };

  const handleClose = () => {
    setError(null);
    setSuccess(false);
    setUsernameStatus({ checking: false });
    onClose();
  };

  const initials = getAvatarInitial(session?.username ?? "");
  const displayName =
    session?.username
      .trim()
      .replace(/\s+/g, " ")
      .replace(/(^|\s)\S/g, (c) => c.toUpperCase()) || "Profile";

  return (
    <DialogShell
      open={open}
      labelledBy="settings-dialog-title"
      width="sm"
      onClose={handleClose}
      className="p-0 overflow-hidden"
    >
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-[8px] bg-[#E60023]/15 text-[#E60023] ring-1 ring-[#E60023]/30">
            <KeyRound className="h-5 w-5" />
          </div>
          <div>
            <h2 id="settings-dialog-title" className="text-lg font-bold tracking-tight text-white">
              Account Settings
            </h2>
            <p className="text-xs text-[#8E8E8E]">Manage your profile and credentials</p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleClose}
          aria-label="Close settings"
          className="flex h-8 w-8 items-center justify-center rounded-[8px] border border-[#2C2C2C] bg-[#1A1A1A] text-[#A3A3A3] hover:border-[#383838] hover:bg-[#222222] hover:text-white transition-colors"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Profile Card */}
      <div className="px-6 pb-1">
        <div className="flex items-center gap-4 rounded-[12px] border border-[#242424] bg-[#161616] p-4">
          <div
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-lg font-bold text-white uppercase"
            style={{ background: "linear-gradient(135deg, #E60023, #990017)" }}
          >
            {initials}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-white truncate">{displayName}</p>
            <p className="text-xs text-[#8E8E8E] capitalize">{liveUser?.role ?? "viewer"}</p>
          </div>
          <div className="flex items-center gap-2">
            {liveUser?.role === "admin" && (
              <Link
                href="/admin"
                onClick={onClose}
                className="flex items-center gap-1.5 rounded-[6px] border border-[#2E2E2E] bg-[#1A1A1A] px-3 py-1.5 text-xs font-medium text-[#A3A3A3] transition-all outline-none hover:border-[#E60023]/40 hover:bg-[#E60023]/10 hover:text-white"
              >
                <Shield className="h-3.5 w-3.5 text-[#E60023]" />
                Admin
              </Link>
            )}
          </div>
        </div>
      </div>

      {/* Edit Profile & Password Form */}
      <form onSubmit={handleSubmit} className="px-6 py-6 space-y-4">
        {success && (
          <div className="flex items-center gap-2.5 rounded-[8px] border border-[#10B981]/30 bg-[#10B981]/10 p-3 text-xs text-[#34D399]">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>Profile updated successfully.</span>
          </div>
        )}

        {error && (
          <div className="flex items-center gap-2.5 rounded-[8px] border border-[#E60023]/30 bg-[#E60023]/10 p-3 text-xs text-[#FF4D6D]">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Change Username Field with Real-Time Availability Checker */}
        <div className="space-y-1.5">
          <div className="flex h-4 items-center justify-between">
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]">
              Change Username
            </label>
            {usernameStatus.checking && (
              <span className="flex items-center gap-1 text-[11px] text-[#A3A3A3]">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>Checking...</span>
              </span>
            )}
            {!usernameStatus.checking && usernameStatus.available === true && (
              <span className="flex items-center gap-1 text-[11px] text-[#33D17A]">
                <CheckCircle2 className="h-3 w-3" />
                <span>Available</span>
              </span>
            )}
            {!usernameStatus.checking && usernameStatus.available === false && usernameStatus.message && (
              <span className="flex items-center gap-1 text-[11px] text-[#FF5C5C]">
                <AlertCircle className="h-3 w-3" />
                <span>{usernameStatus.message}</span>
              </span>
            )}
          </div>
          <CustomTextInput
            value={username}
            onChange={(e) => {
              setUsername(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Enter username"
            leftIcon={<User className="h-4 w-4" />}
            autoComplete="username"
            required
            disabled={loading}
          />
        </div>

        {/* New Password Field (Optional) */}
        <div className="space-y-1.5">
          <label className="block text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]">
            New Password <span className="text-[#666] font-normal lowercase">(optional)</span>
          </label>
          <CustomPasswordInput
            value={newPassword}
            onChange={(e) => {
              setNewPassword(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Leave blank to keep existing password"
            autoComplete="new-password"
            disabled={loading}
          />
          {newPassword && <PasswordStrengthMeter password={newPassword} />}
        </div>

        {/* Confirm Password Field (Only when new password is being set) */}
        {newPassword && (
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]">
              Confirm New Password
            </label>
            <CustomPasswordInput
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Re-enter new password"
              autoComplete="new-password"
              required={!!newPassword}
              disabled={loading}
            />
          </div>
        )}

        <div className="pt-2">
          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-[8px] bg-[#E60023] py-2.5 text-xs font-semibold text-white shadow-lg transition-all duration-150 hover:bg-[#CC001F] active:bg-[#B3001B] disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? "Saving Changes…" : "Save Changes"}
          </button>
        </div>
      </form>
    </DialogShell>
  );
}
