"use client";

import React, { useState } from "react";
import { CheckCircle2, ShieldAlert, UserPlus, X } from "lucide-react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { friendlyAuthError } from "./authErrors";
import { ProfileAvatar } from "./ProfileAvatar";
import { DialogShell } from "../screenroom/primitives/DialogShell";
import { CustomTextInput } from "../primitives/CustomTextInput";
import { CustomPasswordInput } from "../primitives/CustomPasswordInput";
import { PasswordStrengthMeter } from "../primitives/PasswordStrengthMeter";

interface CreateProfileModalProps {
  open: boolean;
  onClose: () => void;
  onProfileCreated?: (user: { userId: string; username: string; token: string }) => void;
}

export function CreateProfileModal({
  open,
  onClose,
  onProfileCreated,
}: CreateProfileModalProps) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const createProfileMutation = useMutation(api.users.createProfile);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(false);

    const trimmed = name.trim();
    if (!trimmed || trimmed.length < 3) {
      setError("Profile name must be at least 3 characters long");
      return;
    }

    if (trimmed.length > 20) {
      setError("Profile name cannot exceed 20 characters");
      return;
    }

    if (!/^[a-zA-Z0-9_\-\. ]+$/.test(trimmed)) {
      setError("Profile name can only contain letters, numbers, spaces, and hyphens");
      return;
    }

    if (password.length < 8) {
      setError("Password must be at least 8 characters long");
      return;
    }

    if (password !== confirmPassword) {
      setError("Passwords do not match");
      return;
    }

    setLoading(true);
    try {
      const result = await createProfileMutation({
        username: trimmed,
        password,
      });

      setSuccess(true);
      if (onProfileCreated) {
        onProfileCreated({
          userId: result.userId,
          username: result.username,
          token: result.token,
        });
      }
      handleClose();
    } catch (err: unknown) {
      setError(friendlyAuthError(err, "Failed to create profile. Please try again."));
    } finally {
      setLoading(false);
    }
  };

  const handleClose = () => {
    setName("");
    setPassword("");
    setConfirmPassword("");
    setError(null);
    setSuccess(false);
    onClose();
  };

  // Live avatar title
  const displayName = name.trim() || "Add Profile";

  return (
    <DialogShell
      open={open}
      labelledBy="create-profile-dialog-title"
      width="sm"
      onClose={handleClose}
      className="p-0 overflow-hidden"
    >
      {/* Header — layered title block matching UserSettingsModal */}
      <div className="flex items-center justify-between px-6 py-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-[8px] bg-[#E60023]/15 text-[#E60023] ring-1 ring-[#E60023]/30">
            <UserPlus className="h-5 w-5" />
          </div>
          <div>
            <h2 id="create-profile-dialog-title" className="text-lg font-bold tracking-tight text-white">
              Add Profile
            </h2>
            <p className="text-xs text-[#8E8E8E]">Create a new profile to personalize your experience</p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleClose}
          aria-label="Close"
          className="flex h-8 w-8 items-center justify-center rounded-[8px] border border-[#2C2C2C] bg-[#1A1A1A] text-[#A3A3A3] hover:border-[#383838] hover:bg-[#222222] hover:text-white transition-colors"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Profile Avatar Live Preview Card */}
      <div className="px-6 pb-1">
        <div className="flex items-center gap-4 rounded-[12px] border border-[#242424] bg-[#161616] p-4">
          <ProfileAvatar
            name={displayName}
            size="md"
            className="ring-1 ring-white/10"
          />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-white capitalize truncate">
              {displayName}
            </p>
            <p className="text-xs text-[#8E8E8E]">Viewer Profile</p>
          </div>
        </div>
      </div>

      {/* Create Profile Form */}
      <form onSubmit={handleSubmit} className="px-6 py-6 space-y-4">
        {success && (
          <div className="flex items-center gap-2.5 rounded-[8px] border border-[#10B981]/30 bg-[#10B981]/10 p-3 text-xs text-[#34D399]">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>Profile created successfully!</span>
          </div>
        )}

        {error && (
          <div className="flex items-center gap-2.5 rounded-[8px] border border-[#E60023]/30 bg-[#E60023]/10 p-3 text-xs text-[#FF4D6D]">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <CustomTextInput
          label="Profile Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Alex"
          autoFocus
          required
          disabled={loading}
        />

        <div className="space-y-2">
          <CustomPasswordInput
            label="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Min. 8 characters"
            autoComplete="new-password"
            required
            disabled={loading}
          />
          <PasswordStrengthMeter password={password} />
        </div>

        <CustomPasswordInput
          label="Confirm Password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          placeholder="Re-enter password"
          autoComplete="new-password"
          required
          disabled={loading}
        />

        <div className="pt-2 flex flex-col gap-2">
          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-[8px] bg-[#E60023] py-2.5 text-xs font-semibold text-white shadow-lg transition-all duration-150 hover:bg-[#CC001F] active:bg-[#B3001B] disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? "Creating Profile…" : "Create Profile"}
          </button>
          <button
            type="button"
            onClick={handleClose}
            disabled={loading}
            className="w-full text-center text-[#8E8E8E] hover:text-white transition-colors text-xs uppercase tracking-wider py-1.5 font-medium"
          >
            Cancel
          </button>
        </div>
      </form>
    </DialogShell>
  );
}
