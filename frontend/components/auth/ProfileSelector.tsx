"use client";

import React, { useState } from "react";
import Image from "next/image";
import { motion } from "framer-motion";
import { CinematicBackdrop } from "./CinematicBackdrop";
import { SignInForm } from "./SignInForm";
import { SignUpForm } from "./SignUpForm";
import { AllProfilesDirectoryModal } from "./AllProfilesDirectoryModal";

interface ProfileSelectorProps {
  onLogin: (session: { userId: string; username: string; token: string }) => void;
}

export function ProfileSelector({ onLogin }: ProfileSelectorProps) {
  const [authMode, setAuthMode] = useState<"signin" | "signup">("signin");
  const [isDirectoryOpen, setIsDirectoryOpen] = useState(false);
  const [selectedDirectoryUser, setSelectedDirectoryUser] = useState("");

  return (
    <motion.main
      initial={{ opacity: 0, scale: 0.99 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.99, transition: { duration: 0.3, ease: "easeOut" } }}
      transition={{
        duration: 0.5,
        ease: [0.16, 1, 0.3, 1],
      }}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center overflow-y-auto sm:overflow-hidden bg-[#0A0A0A] text-white font-sans select-none selection:bg-[#E60023] selection:text-white lg:flex-row lg:items-stretch lg:justify-start"
      style={{ transform: "translateZ(0)" }}
    >
      {/* 1. Dynamic Cinematic Backdrop: 3 continuous high-visibility poster marquee tracks */}
      <CinematicBackdrop />

      {/*
          Brand showcase (desktop lg+): display-size mark with a deep
          grounding shadow, vertically centered in the left half so it holds
          the same visual plane as the auth card. Below lg this block stays
          hidden and the classic centered card renders exactly as before.
      */}
      <div className="relative z-20 hidden lg:flex lg:w-1/2 lg:items-center lg:justify-end lg:pr-16 pointer-events-none select-none">
        <Image
          src="/hafflix-logo.png"
          unoptimized
          alt="Hafflix"
          width={640}
          height={181}
          priority
          className="h-28 w-auto object-contain drop-shadow-[0_8px_28px_rgba(0,0,0,0.9)] xl:h-32"
        />
      </div>

      {/* 3. Foreground Solid Obsidian Auth Card — Zero Layout Shift, Zero Jigger */}
      <div className="relative z-20 w-full max-w-md px-4 sm:px-0 my-auto flex flex-col items-center lg:w-1/2 lg:max-w-none lg:px-6 lg:items-start lg:pl-16">
        <div className="w-full rounded-[16px] border border-[#262626] bg-[#141414] p-6 sm:p-8 shadow-[0_24px_64px_rgba(0,0,0,0.92)] lg:max-w-md">
          {/* Segmented Mode Switcher: generous gutters so the sliding
              indicator and hover states never crowd each other. Geometry:
              padding 8px + 12px gap → columns are (100% − 28px)/2. */}
          <div className="relative grid grid-cols-2 p-2 gap-3 rounded-[12px] bg-[#0A0A0A] border border-[#262626] mb-6 select-none">
            {/* Composited Sliding Indicator (runs on compositor thread, 100% immune to hydration pop) */}
            <div
              className="absolute top-2 bottom-2 rounded-[8px] bg-[#202020] shadow-sm ring-1 ring-white/10 pointer-events-none transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] will-change-transform"
              style={{
                left: "8px",
                width: "calc(50% - 14px)",
                transform:
                  authMode === "signin"
                    ? "translate3d(0, 0, 0)"
                    : "translate3d(calc(100% + 12px), 0, 0)",
              }}
            />

            <button
              type="button"
              onClick={() => setAuthMode("signin")}
              className={`relative z-10 h-9 flex items-center justify-center text-xs font-semibold rounded-[8px] transition-colors duration-150 outline-none select-none ${
                authMode === "signin" ? "text-white" : "text-[#8E8E8E] hover:text-[#D4D4D4]"
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => setAuthMode("signup")}
              className={`relative z-10 h-9 flex items-center justify-center text-xs font-semibold rounded-[8px] transition-colors duration-150 outline-none select-none ${
                authMode === "signup" ? "text-white" : "text-[#8E8E8E] hover:text-[#D4D4D4]"
              }`}
            >
              Create Profile
            </button>
          </div>

          {/* Form Stack: Fixed 345px Grid Cell — GPU Composited Opacity Cross-Fade, Zero Reflow, Zero Jigger */}
          <div className="relative grid grid-cols-1 grid-rows-1 w-full h-[345px] overflow-hidden">
            {/* Form A: Sign In */}
            <div
              className={`col-start-1 row-start-1 w-full h-full transition-opacity duration-200 ease-out will-change-[opacity] ${
                authMode === "signin"
                  ? "opacity-100 pointer-events-auto z-10"
                  : "opacity-0 pointer-events-none z-0"
              }`}
              style={{ transform: "translateZ(0)" }}
            >
              <SignInForm
                initialUsername={selectedDirectoryUser}
                onLogin={onLogin}
                onOpenDirectory={() => setIsDirectoryOpen(true)}
              />
            </div>

            {/* Form B: Create Profile */}
            <div
              className={`col-start-1 row-start-1 w-full h-full transition-opacity duration-200 ease-out will-change-[opacity] ${
                authMode === "signup"
                  ? "opacity-100 pointer-events-auto z-10"
                  : "opacity-0 pointer-events-none z-0"
              }`}
              style={{ transform: "translateZ(0)" }}
            >
              <SignUpForm
                onLogin={onLogin}
                onSwitchToSignIn={() => setAuthMode("signin")}
              />
            </div>
          </div>

          {/* Fixed Stationary Footer */}
          <div className="mt-5 text-center min-h-[20px] flex items-center justify-center">
            <p className="text-xs text-[#8E8E8E]">
              {authMode === "signin" ? (
                <>
                  New to Hafflix?{" "}
                  <button
                    type="button"
                    onClick={() => setAuthMode("signup")}
                    className="text-white hover:underline font-semibold ml-1 outline-none"
                  >
                    Create Profile
                  </button>
                </>
              ) : (
                <>
                  Already have a profile?{" "}
                  <button
                    type="button"
                    onClick={() => setAuthMode("signin")}
                    className="text-white hover:underline font-semibold ml-1 outline-none"
                  >
                    Sign In
                  </button>
                </>
              )}
            </p>
          </div>
        </div>
      </div>

      {/* 4. Searchable All-Profiles Directory Modal */}
      <AllProfilesDirectoryModal
        open={isDirectoryOpen}
        onClose={() => setIsDirectoryOpen(false)}
        onSelectProfile={(username) => {
          setSelectedDirectoryUser(username);
          setAuthMode("signin");
        }}
      />
    </motion.main>
  );
}
