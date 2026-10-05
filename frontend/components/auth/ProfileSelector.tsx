"use client";

import React, { useState, useEffect, useRef } from "react";
import Image from "next/image";
import { Plus } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { useQuery, useMutation, useConvex } from "convex/react";
import { api } from "@/convex/_generated/api";
import { CustomPasswordInput } from "@/components/primitives/CustomPasswordInput";
import { ProfileAvatar } from "./ProfileAvatar";
import { CreateProfileModal } from "./CreateProfileModal";
import { friendlyAuthError } from "./authErrors";

interface ProfileSelectorProps {
  onLogin: (session: { userId: string; username: string; role: string }) => void;
  isLogout?: boolean;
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

// Normal gray skeleton name container widths (all valid Tailwind spacing classes)
// 4th slot uses w-20 so it generates cleanly without empty placeholder bugs
const SKELETON_NAME_WIDTHS = ["w-16", "w-20", "w-14", "w-20", "w-16"];

export function ProfileSelector({ onLogin, isLogout = false }: ProfileSelectorProps) {
  // Query top 5 most active profiles directly from Convex
  const activeProfiles = useQuery(api.users.listTopActive, { limit: 5 });
  const loginMutation = useMutation(api.users.login);
  const convex = useConvex();

  const [selectedUser, setSelectedUser] = useState<any | null>(null);
  const [password, setPassword] = useState("");
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [isWarming, setIsWarming] = useState(false);
  const [error, setError] = useState("");
  const [isAddProfileOpen, setIsAddProfileOpen] = useState(false);

  // The staggered entrance plays exactly once — the first time the grid mounts.
  const gridAnimated = useRef(false);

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
        // Pre-warm the continue-watching rail through the shared Convex client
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

  const handleProfileCreated = async (newProfile: {
    userId: string;
    username: string;
    role: string;
  }) => {
    // Automatically log the viewer into the newly created profile with warm cache
    setIsWarming(true);
    try {
      await Promise.race([
        convex.query(api.continueWatching.list, { userId: newProfile.userId }),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("warm timeout")), 2500),
        ),
      ]);
    } catch {
      // Proceed
    }
    setIsWarming(false);
    onLogin({
      userId: newProfile.userId,
      username: newProfile.username,
      role: newProfile.role,
    });
  };

  // Brand wash in the logo's own red
  const washCore = "rgb(250, 26, 18)";

  return (
    <motion.main
      initial={isLogout ? { opacity: 0 } : false}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.35, ease: EASE }}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center overflow-hidden bg-[#0A0A0A] text-white font-sans select-none selection:bg-[#E60023] selection:text-white"
    >
      {/* Ambient brand red radial wash: smoothly blooms/eases into view on logout */}
      <motion.div
        aria-hidden="true"
        initial={isLogout ? { opacity: 0 } : false}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.6, ease: EASE, delay: isLogout ? 0.05 : 0 }}
        className="pointer-events-none absolute inset-0"
        style={{
          background: `radial-gradient(150% 110% at 50% 0%, color-mix(in srgb, ${washCore} 42%, transparent) 0%, color-mix(in srgb, ${washCore} 15%, transparent) 45%, transparent 72%)`,
        }}
      />

      {/* Hafflix lockup — matches preveil and main Masthead bar geometry exactly */}
      <motion.div
        initial={isLogout ? { opacity: 0 } : false}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.45, ease: EASE, delay: isLogout ? 0.08 : 0 }}
        className="absolute top-4 left-0 flex h-16 items-center px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14"
      >
        <Image
          src="/hafflix-logo.png"
          unoptimized
          alt="Hafflix"
          width={640}
          height={181}
          priority
          className="h-6 w-auto object-contain"
        />
      </motion.div>

      <div className="w-full max-w-5xl px-6 flex flex-col items-center">
        <AnimatePresence mode="wait" initial={false}>
          {!selectedUser ? (
            /* Profile Selection View */
            <motion.div
              key="profile-selection"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, transition: { duration: 0.18, ease: EASE } }}
              transition={{ duration: 0.25, ease: EASE }}
              className="flex flex-col items-center w-full"
            >
              {/* Rock-solid pure white heading: anchored at fixed vertical coordinates with zero layout shift */}
              <h1 className="text-xl sm:text-2xl md:text-3xl font-bold tracking-tight text-white mb-6 sm:mb-8 select-none drop-shadow-[0_2px_12px_rgba(0,0,0,0.95)]">
                Who&apos;s watching?
              </h1>

              {/* Dynamic Profiles Content: Grid stacking guarantees zero height collapse during crossfade */}
              <div className="grid grid-cols-1 grid-rows-1 place-items-center w-full min-h-[170px] sm:min-h-[190px] md:min-h-[190px] lg:min-h-[215px]">
                <AnimatePresence>
                  {activeProfiles === undefined ? (
                    /* Redesigned Normal Gray Skeletons: 5 profile slots + 1 dotted Add Profile slot */
                    <motion.div
                      key="profiles-skeleton"
                      initial={{ opacity: 1 }}
                      exit={{ opacity: 0, transition: { duration: 0.2, ease: EASE } }}
                      className="col-start-1 row-start-1 flex flex-wrap items-center justify-center gap-1 sm:gap-2 md:gap-2 lg:gap-4 w-full"
                    >
                      {/* 5 standard gray profile skeletons */}
                      {Array.from({ length: 5 }).map((_, idx) => (
                        <div
                          key={`skel-profile-${idx}`}
                          className="flex flex-col items-center gap-2.5 rounded-[12px] px-2.5 py-3 lg:px-4 lg:py-4 select-none"
                        >
                          <div className="relative aspect-square shrink-0 overflow-hidden flex items-center justify-center rounded-md w-24 h-24 sm:w-28 sm:h-28 md:w-28 md:h-28 lg:w-32 lg:h-32 bg-[#181818] border border-[#262626] shadow-[0_4px_16px_rgba(0,0,0,0.4)] animate-skeleton-gray">
                            {/* Inner neutral avatar silhouette */}
                            <svg
                              className="h-11 w-11 sm:h-12 sm:w-12 md:h-14 md:w-14 text-[#2E2E2E]"
                              fill="currentColor"
                              viewBox="0 0 24 24"
                              aria-hidden="true"
                            >
                              <path
                                fillRule="evenodd"
                                d="M12 4a4 4 0 100 8 4 4 0 000-8zm-6.17 14c.48-2.83 2.94-5 5.92-5s5.44 2.17 5.92 5H5.83z"
                                clipRule="evenodd"
                              />
                            </svg>
                          </div>
                          {/* Name container matching live profile typography dimensions (all 5 slots generate valid boxes) */}
                          <div className="flex h-5 md:h-6 items-center justify-center">
                            <div
                              className={`h-4 rounded-[4px] bg-[#222222] animate-skeleton-gray ${
                                SKELETON_NAME_WIDTHS[idx % SKELETON_NAME_WIDTHS.length]
                              }`}
                            />
                          </div>
                        </div>
                      ))}

                      {/* 6th Slot: Add Profile skeleton with dotted border */}
                      <div
                        key="skel-add-profile"
                        className="flex flex-col items-center gap-2.5 rounded-[12px] px-2.5 py-3 lg:px-4 lg:py-4 select-none"
                      >
                        <div className="relative aspect-square shrink-0 overflow-hidden flex items-center justify-center rounded-md w-24 h-24 sm:w-28 sm:h-28 md:w-28 md:h-28 lg:w-32 lg:h-32 border-2 border-dotted border-[#2E2E2E] bg-[#141414]/40 animate-skeleton-gray">
                          <Plus className="h-9 w-9 text-[#2E2E2E]" />
                        </div>
                        <div className="flex h-5 md:h-6 items-center justify-center">
                          <div className="h-4 w-16 rounded-[4px] bg-[#222222] animate-skeleton-gray" />
                        </div>
                      </div>
                    </motion.div>
                  ) : (
                    /* Live Profile Buttons: Top 5 most active profiles + 6th slot "Add Profile" */
                    <motion.div
                      key="active-profiles"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0, transition: { duration: 0.15, ease: EASE } }}
                      transition={{ duration: 0.25, ease: EASE }}
                      className="col-start-1 row-start-1 flex flex-wrap items-center justify-center gap-1 sm:gap-2 md:gap-2 lg:gap-4 w-full"
                    >
                      {/* Top 5 Active Profiles */}
                      {activeProfiles.map((user, index) => (
                        <motion.button
                          key={user._id}
                          type="button"
                          initial={gridAnimated.current ? { opacity: 1 } : { opacity: 0 }}
                          animate={{ opacity: 1 }}
                          transition={{
                            duration: 0.25,
                            ease: EASE,
                            delay: gridAnimated.current
                              ? 0
                              : STAGGER_BASE_DELAY + index * STAGGER_STEP,
                          }}
                          data-hover-lift="true"
                          onClick={() => {
                            gridAnimated.current = true;
                            setSelectedUser(user);
                            setPassword("");
                            setError("");
                          }}
                          className="group flex flex-col items-center gap-2.5 rounded-[12px] px-2.5 py-3 lg:px-4 lg:py-4 transition-colors duration-200 ease-out hover:bg-white/[0.06] outline-none"
                        >
                          <ProfileAvatar name={user.username} size="lg" />
                          <span className="font-sans text-sm md:text-base text-[#A3A3A3] group-hover:text-white transition-colors duration-200 capitalize font-medium text-center truncate max-w-[110px] sm:max-w-[130px] leading-5 md:leading-6">
                            {user.username}
                          </span>
                        </motion.button>
                      ))}

                      {/* 6th Slot: Add Profile with Dotted Border */}
                      <motion.button
                        key="add-profile-slot"
                        type="button"
                        initial={gridAnimated.current ? { opacity: 1 } : { opacity: 0 }}
                        animate={{ opacity: 1 }}
                        transition={{
                          duration: 0.25,
                          ease: EASE,
                          delay: gridAnimated.current
                            ? 0
                            : STAGGER_BASE_DELAY + activeProfiles.length * STAGGER_STEP,
                        }}
                        data-hover-lift="true"
                        onClick={() => {
                          gridAnimated.current = true;
                          setIsAddProfileOpen(true);
                        }}
                        className="group flex flex-col items-center gap-2.5 rounded-[12px] px-2.5 py-3 lg:px-4 lg:py-4 transition-colors duration-200 ease-out hover:bg-white/[0.06] outline-none"
                      >
                        <div
                          className="relative aspect-square shrink-0 overflow-hidden flex items-center justify-center rounded-md w-24 h-24 sm:w-28 sm:h-28 md:w-28 md:h-28 lg:w-32 lg:h-32 border-2 border-dotted border-[#3E3E3E] group-hover:border-[#E50914] group-hover:bg-[#E50914]/10 transition-all duration-200 shadow-sm"
                          style={{ background: "rgba(255, 255, 255, 0.02)" }}
                        >
                          <Plus className="h-10 w-10 sm:h-11 sm:w-11 md:h-12 md:w-12 text-[#737373] group-hover:text-[#E50914] group-hover:scale-110 transition-all duration-200" />
                        </div>
                        <span className="font-sans text-sm md:text-base text-[#A3A3A3] group-hover:text-white transition-colors duration-200 font-medium text-center truncate max-w-[110px] sm:max-w-[130px] leading-5 md:leading-6">
                          Add Profile
                        </span>
                      </motion.button>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </motion.div>
          ) : (
            /* Password Authentication Modal/Card */
            <motion.div
              key="password-view"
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
                <p className="text-xs text-[#8E8E8E] mt-1">
                  Enter your password to start watching
                </p>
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
                      className="text-[#FF4D6D] text-xs text-center font-medium bg-[#E60023]/10 py-2.5 px-3 rounded-[8px] border border-[#E60023]/25"
                    >
                      {error}
                    </motion.div>
                  )}
                </AnimatePresence>

                <button
                  type="submit"
                  disabled={isLoggingIn || isWarming}
                  className="w-full bg-[#E60023] hover:bg-[#CC001F] active:bg-[#B3001B] disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold py-3 px-6 rounded-[8px] text-sm transition-colors duration-150 flex items-center justify-center h-11 outline-none focus-visible:bg-[#CC001F]"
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
      </div>

      {/* Add Profile Modal */}
      <CreateProfileModal
        open={isAddProfileOpen}
        onClose={() => setIsAddProfileOpen(false)}
        onProfileCreated={handleProfileCreated}
      />
    </motion.main>
  );
}
