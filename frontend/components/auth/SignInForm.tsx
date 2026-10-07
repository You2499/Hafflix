"use client";

import React, { useState, useRef, useEffect } from "react";
import { User, Lock, AlertCircle } from "lucide-react";
import { useMutation, useConvex } from "convex/react";
import { api } from "@/convex/_generated/api";
import { CustomTextInput } from "@/components/primitives/CustomTextInput";
import { CustomPasswordInput } from "@/components/primitives/CustomPasswordInput";
import { friendlyAuthError } from "./authErrors";

interface SignInFormProps {
  initialUsername?: string;
  onLogin: (session: { userId: string; username: string; token: string }) => void;
  onOpenDirectory: () => void;
}

export function SignInForm({
  initialUsername = "",
  onLogin,
  onOpenDirectory,
}: SignInFormProps) {
  const [username, setUsername] = useState(initialUsername);
  const [password, setPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const loginMutation = useMutation(api.users.login);
  const convex = useConvex();

  useEffect(() => {
    if (initialUsername) {
      setUsername(initialUsername);
      setError(null);
      setTimeout(() => passwordInputRef.current?.focus(), 50);
    }
  }, [initialUsername]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUsername = username.trim();
    if (!cleanUsername) {
      setError("Please enter your username");
      return;
    }
    if (!password) {
      setError("Please enter your password");
      return;
    }

    try {
      setIsSubmitting(true);
      setError(null);

      const result = await loginMutation({
        username: cleanUsername,
        password,
      });

      if (result.success) {
        // Pre-warm continue-watching cache during transition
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
      } else {
        setError("Invalid username or password");
      }
    } catch (err: unknown) {
      setError(friendlyAuthError(err, "Failed to sign in. Please verify your credentials."));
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
            <button
              type="button"
              onClick={onOpenDirectory}
              className="flex h-4 items-center text-[11px] text-[#8E8E8E] hover:text-white transition-colors outline-none focus-visible:underline"
            >
              Browse Accounts
            </button>
          </div>
          <CustomTextInput
            value={username}
            onChange={(e) => {
              setUsername(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Enter your username"
            disabled={isSubmitting}
            autoComplete="username"
            autoFocus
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
            ref={passwordInputRef}
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Enter your password"
            disabled={isSubmitting}
            autoComplete="current-password"
            leftIcon={<Lock className="h-4 w-4" />}
          />
        </div>
      </div>

      {/* Reserved error slot: pinned above the submit button at a fixed
          height whether or not an error is showing, so validation messages
          never resize the card, shift inputs, or move the submit button. */}
      <div className="absolute inset-x-0 bottom-[52px] flex min-h-[34px] items-center" aria-live="polite">
        {error && (
          <div className="flex w-full items-center gap-2 rounded-[8px] bg-[#E60023]/10 border border-[#E60023]/30 px-3.5 py-1.5 text-xs text-[#FF5C5C]">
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
        {isSubmitting ? "Signing In…" : "Sign In"}
      </button>
    </form>
  );
}
