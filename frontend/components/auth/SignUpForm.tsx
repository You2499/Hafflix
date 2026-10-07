"use client";

import React, { useState, useEffect } from "react";
import { User, Lock, CheckCircle2, AlertCircle } from "lucide-react";
import { useMutation, useConvex } from "convex/react";
import { api } from "@/convex/_generated/api";
import { CustomTextInput } from "@/components/primitives/CustomTextInput";
import { CustomPasswordInput } from "@/components/primitives/CustomPasswordInput";
import { PasswordStrengthMeter } from "@/components/primitives/PasswordStrengthMeter";
import { friendlyAuthError } from "./authErrors";

interface SignUpFormProps {
  onLogin: (session: { userId: string; username: string; token: string }) => void;
  onSwitchToSignIn: () => void;
}

export function SignUpForm({ onLogin, onSwitchToSignIn }: SignUpFormProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Real-time username availability check state
  const [usernameStatus, setUsernameStatus] = useState<{
    checking: boolean;
    available?: boolean;
    message?: string;
  }>({ checking: false });

  const convex = useConvex();
  const createProfileMutation = useMutation(api.users.createProfile);

  // Debounced username availability lookup
  useEffect(() => {
    const trimmed = username.trim().toLowerCase();
    if (!trimmed || trimmed.length < 3) {
      setUsernameStatus({ checking: false });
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
  }, [username, convex]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUsername = username.trim().toLowerCase();

    if (!cleanUsername || cleanUsername.length < 3) {
      setError("Username must be at least 3 characters long");
      return;
    }

    if (usernameStatus.available === false) {
      setError(usernameStatus.message || "Username is not available");
      return;
    }

    if (!password || password.length < 8) {
      setError("Password must be at least 8 characters long");
      return;
    }

    // Strength is advisory only (meter above): any 8+ char password is
    // accepted, however weak. All other validations still reject.
    if (password !== confirmPassword) {
      setError("Passwords do not match");
      return;
    }

    try {
      setIsSubmitting(true);
      setError(null);

      const result = await createProfileMutation({
        username: cleanUsername,
        password,
      });

      // Pre-warm continue-watching cache
      try {
        await Promise.race([
          convex.query(api.continueWatching.list, { userId: result.userId }),
          new Promise((_, reject) => setTimeout(() => reject(new Error("warm timeout")), 2500)),
        ]);
      } catch {
        // Non-fatal
      }

      onLogin({
        userId: result.userId,
        username: result.username,
        token: result.token,
      });
    } catch (err: unknown) {
      setError(friendlyAuthError(err, "Failed to create profile. Please try again."));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="relative h-[345px] w-full flex flex-col gap-3.5">
      <div className="flex flex-col gap-3.5 w-full">
        <div className="space-y-1.5">
          <div className="flex h-4 items-center justify-between">
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]">
              Username
            </label>
            {usernameStatus.available === true && (
              <span className="flex items-center gap-1 text-[11px] text-[#33D17A]">
                <CheckCircle2 className="h-3 w-3" />
                <span>Available</span>
              </span>
            )}
            {usernameStatus.available === false && usernameStatus.message && (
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
            placeholder="Choose a username"
            disabled={isSubmitting}
            autoComplete="username"
            leftIcon={<User className="h-4 w-4" />}
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]">
              Password
            </label>
          </div>
          <CustomPasswordInput
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Min. 8 characters"
            disabled={isSubmitting}
            autoComplete="new-password"
            leftIcon={<Lock className="h-4 w-4" />}
          />
          {/* Reserved meter slot: the strength meter appearing on first
              keystroke must not push the confirm field down. */}
          <div className="min-h-[34px]">
            {password && <PasswordStrengthMeter password={password} showFeedback={false} />}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]">
              Confirm Password
            </label>
          </div>
          <CustomPasswordInput
            value={confirmPassword}
            onChange={(e) => {
              setConfirmPassword(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Re-enter password"
            disabled={isSubmitting}
            autoComplete="new-password"
            leftIcon={<Lock className="h-4 w-4" />}
          />
        </div>
      </div>

      {/* Reserved error slot: pinned above the submit button at a fixed
          height whether or not an error is showing, so validation messages
          never resize the card, shift inputs, or move the submit button. */}
      <div className="absolute inset-x-0 bottom-[52px] flex min-h-[34px] items-center" aria-live="polite">
        {error && (
          <div className="flex w-full items-center gap-2 rounded-[8px] bg-[#E60023]/10 border border-[#E60023]/30 px-3 py-1.5 text-xs text-[#FF5C5C]">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="line-clamp-2">{error}</span>
          </div>
        )}
      </div>

      <button
        type="submit"
        disabled={isSubmitting}
        className="absolute inset-x-0 bottom-0 w-full h-11 bg-[#E60023] hover:bg-[#CC001F] active:bg-[#B3001B] disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold rounded-[8px] text-sm transition-colors duration-150 flex items-center justify-center outline-none focus-visible:bg-[#CC001F] shadow-lg shadow-black/40"
      >
        {isSubmitting ? "Creating Profile…" : "Create Profile"}
      </button>
    </form>
  );
}
