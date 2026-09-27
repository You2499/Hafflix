"use client";

import React, { useState, useEffect } from "react";
import Image from "next/image";
import Link from "next/link";
import { useQuery, useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { CustomPasswordInput } from "@/components/primitives/CustomPasswordInput";
import { ProfileAvatar } from "./ProfileAvatar";
import { AuthLoadingScreen } from "./AuthLoadingScreen";

interface ProfileSelectorProps {
  onLogin: (session: { userId: string; username: string; role: string }) => void;
}

export function ProfileSelector({ onLogin }: ProfileSelectorProps) {
  const users = useQuery(api.users.list);
  const loginMutation = useMutation(api.users.login);

  const [selectedUser, setSelectedUser] = useState<any | null>(null);
  const [password, setPassword] = useState("");
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [error, setError] = useState("");

  // Keyboard navigation: Escape cancels selection
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && selectedUser) {
        handleBack();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedUser]);

  const handleBack = () => {
    setSelectedUser(null);
    setPassword("");
    setError("");
  };

  const handleLogin = async () => {
    if (!password.trim()) {
      setError("Password is required");
      return;
    }

    try {
      setIsLoggingIn(true);
      setError("");

      const result = await loginMutation({
        username: selectedUser.username,
        password: password,
      });

      if (result.success) {
        onLogin({
          userId: result.userId,
          username: selectedUser.username,
          role: result.role,
        });
      } else {
        setError("Invalid password");
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to sign in. Please try again.";
      setError(message);
    } finally {
      setIsLoggingIn(false);
    }
  };

  // Dedicated cinema loading screen while queries load
  if (users === undefined) {
    return <AuthLoadingScreen />;
  }

  const activeUsers = users.filter((u: { active: boolean }) => u.active);

  return (
    <main className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#0A0A0A] overflow-hidden text-white font-sans select-none selection:bg-[#E60023] selection:text-white">
      {/* Top Left Hafflix Logo */}
      <div className="absolute top-8 left-8 sm:top-10 sm:left-14">
        <Image
          src="/hafflix-logo.png"
          alt="Hafflix"
          width={640}
          height={181}
          priority
          className="h-7 sm:h-9 w-auto object-contain"
        />
      </div>

      <div className="w-full max-w-5xl px-6 flex flex-col items-center">
        {!selectedUser ? (
          /* Profile Selection Grid */
          <div className="flex flex-col items-center w-full animate-in fade-in zoom-in-95 duration-200">
            <h1 className="text-3xl sm:text-4xl md:text-5xl font-medium tracking-tight text-white mb-10 sm:mb-12">
              Who&apos;s watching?
            </h1>

            {activeUsers.length === 0 ? (
              <div className="text-center text-[#8E8E8E] flex flex-col items-center gap-3 py-8">
                <p className="text-lg font-medium text-white">No profiles available</p>
                <p className="text-sm max-w-sm text-[#A3A3A3]">
                  Ask an administrator to create your account, or open the Admin Console to set up users.
                </p>
                <Link
                  href="/admin?tab=users"
                  className="mt-3 inline-flex items-center gap-2 rounded-md bg-[#E60023] px-5 py-2.5 text-xs font-semibold text-white shadow-lg transition-all duration-150 outline-none hover:bg-[#CC001F] focus-visible:bg-[#CC001F]"
                >
                  Create Profiles in Admin Console
                </Link>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-center gap-6 sm:gap-8 md:gap-10">
                {activeUsers.map((user) => (
                  <button
                    key={user._id}
                    type="button"
                    onClick={() => {
                      setSelectedUser(user);
                      setPassword("");
                      setError("");
                    }}
                    className="group flex flex-col items-center gap-3 sm:gap-4 transition-transform duration-200 ease-out rounded-md outline-none"
                  >
                    <ProfileAvatar
                      name={user.username}
                      size="lg"
                      hoverBorder
                    />
                    <span className="font-sans text-sm sm:text-base md:text-lg text-[#808080] group-hover:text-white transition-colors duration-200 capitalize font-normal text-center truncate max-w-[120px] sm:max-w-[160px]">
                      {user.username}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          /* Password Authentication Modal/Card */
          <div className="flex flex-col items-center w-full max-w-sm animate-in fade-in zoom-in-95 duration-200">
            <div className="mb-6 flex flex-col items-center">
              <ProfileAvatar
                name={selectedUser.username}
                size="xl"
                className="shadow-[0_16px_40px_rgba(0,0,0,0.85)]"
              />
              <h2 className="text-2xl font-semibold text-white mt-4 capitalize">
                {selectedUser.username}
              </h2>
              <p className="text-xs text-[#8E8E8E] mt-1">Enter your password to start watching</p>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleLogin();
              }}
              className="w-full flex flex-col gap-4"
            >
              <CustomPasswordInput
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password"
                disabled={isLoggingIn}
                autoFocus
              />

              {error && (
                <div className="text-[#FF4D6D] text-xs text-center font-medium bg-[#E60023]/10 py-2.5 px-3 rounded-lg border border-[#E60023]/25">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={isLoggingIn}
                className="w-full bg-[#E60023] hover:bg-[#CC001F] active:bg-[#B3001B] disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold py-3 px-6 rounded-md text-sm transition-colors duration-150 flex items-center justify-center h-11 outline-none focus-visible:bg-[#CC001F]"
              >
                {isLoggingIn ? "Signing In…" : "Sign In"}
              </button>

              <button
                type="button"
                onClick={handleBack}
                disabled={isLoggingIn}
                className="text-[#8E8E8E] hover:text-white transition-colors text-xs uppercase tracking-wider py-2 font-medium focus-visible:outline-none focus-visible:underline"
              >
                Cancel
              </button>
            </form>
          </div>
        )}
      </div>
    </main>
  );
}
