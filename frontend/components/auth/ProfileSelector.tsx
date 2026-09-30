"use client";

import React, { useState, useEffect, useRef } from "react";
import Image from "next/image";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { useQuery, useMutation, useConvex } from "convex/react";
import { api } from "@/convex/_generated/api";
import { CustomPasswordInput } from "@/components/primitives/CustomPasswordInput";
import { AuthLoadingScreen } from "./AuthLoadingScreen";
import { ProfileAvatar } from "./ProfileAvatar";
import { friendlyAuthError } from "./authErrors";

interface ProfileSelectorProps {
  onLogin: (session: { userId: string; username: string; role: string }) => void;
}

/**
 * Auth page motion language — deliberately restrained to match the app:
 * opacity + small vertical drifts only, single expo-out-ish easing.
 * No springs, no scale/zoom, no rotation, no pulse, no gradients.
 */
const EASE: [number, number, number, number] = [0, 0, 0.2, 1];

// Stagger is computed per index (plain initial/animate objects) rather than
// declarative variants — identical curve, deterministic ordering.
const STAGGER_STEP = 0.07;
const STAGGER_BASE_DELAY = 0.1;

export function ProfileSelector({ onLogin }: ProfileSelectorProps) {
  const users = useQuery(api.users.list);
  const loginMutation = useMutation(api.users.login);
  const convex = useConvex();

  const [selectedUser, setSelectedUser] = useState<any | null>(null);
  const [password, setPassword] = useState("");
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [isWarming, setIsWarming] = useState(false);
  const [error, setError] = useState("");

  // The staggered entrance plays exactly once — the first time the grid
  // mounts. Every return from the password view instead uses the descend
  // language below. Deliberately a ref, not state: flipping `initial`
  // through a re-render mid-entrance settles animations instantly, which
  // is exactly the died-on-arrival bug this replaces.
  const gridAnimated = useRef(false);

  // Whether Convex users were already resolved on mount. A cold mount
  // (initial load / page refresh) passes through the loading phase, so
  // the brand lockup earns its intro; a logout return lands on warm cache
  // and must not replay it.
  const usersWarmOnMount = useRef(users !== undefined);

  // Keyboard navigation: Escape cancels selection
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && selectedUser && !isWarming) {
        handleBack();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedUser, isWarming]);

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
        // Pre-warm the continue-watching rail through the shared Convex
        // client before entering the app: the result lands in the query
        // cache, so the rail renders from cache on mount instead of
        // popping in late and shoving the rails below it. Bounded and
        // non-blocking — login always proceeds.
        setIsWarming(true);
        try {
          await Promise.race([
            convex.query(api.continueWatching.list, { userId: result.userId }),
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error("warm timeout")), 2500),
            ),
          ]);
        } catch {
          // Proceed regardless — the app covers misses with skeletons.
        }
        setIsWarming(false);
        onLogin({
          userId: result.userId,
          username: selectedUser.username,
          role: result.role,
        });
      } else {
        setError("Invalid password");
      }
    } catch (err: unknown) {
      setError(friendlyAuthError(err, "Failed to sign in. Please try again."));
    } finally {
      setIsLoggingIn(false);
    }
  };

  // Profiles come from a live Convex subscription (useQuery) — when an
  // admin adds a user, it appears here instantly with no refresh.
  // Alphabetical so the grid order is stable everywhere.
  const activeUsers = (users ?? [])
    .filter((u: { active: boolean }) => u.active)
    .sort((a, b) =>
      a.username.localeCompare(b.username, undefined, { sensitivity: "base" }),
    );

  // Brand wash in the logo's own red — measured from hafflix-logo.png
  // (vivid-pixel average: near-pure red). Sampling crushes it through a
  // 64px thumbnail crop, so the exact red is baked in instead.
  const washCore = "rgb(250, 26, 18)";
  // Shell mounts opaque (the veil cuts to an identical canvas invisibly);
  // inner views carry all entrance motion. Never fade the root — its own
  // wash going transparent is exactly the black flash. The wash itself is
  // a separate layer that fades in on the header logo's exact timing
  // (0.3s delay, 0.4s ease cold; instant warm) with the ladder following —
  // tint, mark and grid arrive as one choreographed entrance, including
  // on refresh/first load.
  const washEntrance = usersWarmOnMount.current
    ? { initial: false as const }
    : { initial: { opacity: 0 } as const };
  return (
    <motion.main
      initial={false}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2, ease: EASE }}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center overflow-hidden bg-[#0A0A0A] text-white font-sans select-none selection:bg-[#E60023] selection:text-white"
    >
      <motion.div
        aria-hidden="true"
        {...washEntrance}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.4, ease: EASE, delay: usersWarmOnMount.current ? 0 : 0.3 }}
        className="pointer-events-none absolute inset-0"
        style={{
          background: `radial-gradient(150% 110% at 50% 0%, color-mix(in srgb, ${washCore} 42%, transparent) 0%, color-mix(in srgb, ${washCore} 15%, transparent) 45%, transparent 72%)`,
        }}
      />
      {/* Hafflix lockup — identical bar geometry to the main Masthead.
          Hidden while loading (the centered mark owns that phase). The intro
          plays only off the back of the loading phase (initial load /
          refresh, when users resolve after mount). Logout returns land on
          warm Convex cache (users already defined) so the mark simply
          appears — never re-animates. */}
      {users !== undefined && (
      <motion.div
        initial={usersWarmOnMount.current ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.4, ease: EASE, delay: usersWarmOnMount.current ? 0 : 0.3 }}
        className="absolute top-4 left-0 flex h-16 items-center px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14"
      >
        <Image
          src="/hafflix-logo.png"
          alt="Hafflix"
          width={640}
          height={181}
          priority
          className="h-6 w-auto object-contain"
        />
      </motion.div>
      )}

      <div className="w-full max-w-5xl px-6 flex flex-col items-center">
        {/* Loader hands off to the grid; grid/password overlap. While Convex
            users resolve, hold the exact instant veil (same pixels as the
            pre-hydration gate) — never a second, separate loader. */}
        <AnimatePresence mode="wait">
          {users === undefined ? (
            <AuthLoadingScreen key="auth-loading" instant />
          ) : (
            <AnimatePresence mode="popLayout" key="views">
              {!selectedUser ? (
              /* Profile Selection Grid */
            <motion.div
              key="grid"
              initial={
                gridAnimated.current ? { opacity: 0, y: -14 } : { opacity: 0 }
              }
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8, transition: { duration: 0.16, ease: EASE } }}
              transition={{ duration: 0.25, ease: EASE }}
              onAnimationComplete={() => {
                gridAnimated.current = true;
              }}
              className="flex flex-col items-center w-full"
            >
              <motion.h1
                initial={
                  gridAnimated.current ? { opacity: 0, y: -14 } : { opacity: 0, y: 12 }
                }
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3, ease: EASE, delay: gridAnimated.current ? 0.04 : 0.05 }}
                className="text-xl sm:text-2xl md:text-3xl font-bold tracking-tight text-white mb-6 sm:mb-8"
              >
                Who&apos;s watching?
              </motion.h1>

              {activeUsers.length === 0 ? (
                <motion.div
                  initial={
                    gridAnimated.current ? { opacity: 0, y: -14 } : { opacity: 0, y: 12 }
                  }
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.3, ease: EASE, delay: gridAnimated.current ? 0.04 : 0.12 }}
                  className="text-center text-[#8E8E8E] flex flex-col items-center gap-3 py-8"
                >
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
                </motion.div>
              ) : (
                <div className="flex flex-wrap items-center justify-center gap-1 sm:gap-2 md:gap-2 lg:gap-4">
                  {activeUsers.map((user, index) => (
                    <motion.button
                      key={user._id}
                      type="button"
                      initial={gridAnimated.current ? { opacity: 1, y: 0 } : { opacity: 0, y: 16 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{
                        duration: 0.35,
                        ease: EASE,
                        delay: gridAnimated.current ? 0 : STAGGER_BASE_DELAY + index * STAGGER_STEP,
                      }}
                      data-hover-lift="true"
                      onClick={() => {
                        gridAnimated.current = true;
                        setSelectedUser(user);
                        setPassword("");
                        setError("");
                      }}
                      className="group flex flex-col items-center gap-2.5 rounded-2xl px-2.5 py-3 lg:px-4 lg:py-4 transition-colors duration-200 ease-out hover:bg-white/[0.06] outline-none"
                    >
                      <ProfileAvatar
                        name={user.username}
                        size="lg"
                      />
                      <span className="font-sans text-sm md:text-base text-[#A3A3A3] group-hover:text-white transition-colors duration-200 capitalize font-medium text-center truncate max-w-[110px] sm:max-w-[130px]">
                        {user.username}
                      </span>
                    </motion.button>
                  ))}
                </div>
              )}
            </motion.div>
          ) : (
            /* Password Authentication Modal/Card */
            <motion.div
              key="password"
              initial={{ opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 10, transition: { duration: 0.16, ease: EASE } }}
              transition={{ duration: 0.32, ease: EASE }}
              className="flex flex-col items-center w-full max-w-sm"
            >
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
                  disabled={isLoggingIn || isWarming}
                  autoFocus
                />

                <AnimatePresence>
                  {error && (
                    <motion.div
                      key="login-error"
                      initial={{ opacity: 0, y: -6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.2, ease: EASE }}
                      className="text-[#FF4D6D] text-xs text-center font-medium bg-[#E60023]/10 py-2.5 px-3 rounded-lg border border-[#E60023]/25"
                    >
                      {error}
                    </motion.div>
                  )}
                </AnimatePresence>

                <button
                  type="submit"
                  disabled={isLoggingIn || isWarming}
                  className="w-full bg-[#E60023] hover:bg-[#CC001F] active:bg-[#B3001B] disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold py-3 px-6 rounded-md text-sm transition-colors duration-150 flex items-center justify-center h-11 outline-none focus-visible:bg-[#CC001F]"
                >
                  {isLoggingIn ? "Signing In…" : "Sign In"}
                </button>

                <button
                  type="button"
                  onClick={handleBack}
                  disabled={isLoggingIn || isWarming}
                  className="text-[#8E8E8E] hover:text-white transition-colors text-xs uppercase tracking-wider py-2 font-medium focus-visible:outline-none focus-visible:underline"
                >
                  Cancel
                </button>
              </form>
            </motion.div>
          )}
          </AnimatePresence>
        )}
        </AnimatePresence>
      </div>
    </motion.main>
  );
}
