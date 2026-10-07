"use client";

import React from "react";
import Image from "next/image";
import { motion, useReducedMotion } from "framer-motion";

/**
 * Hafflix cinema loading screen.
 * Same flat canvas + diffused brand-red wash as the profile selector so the
 * handoff between the two is invisible. The wordmark performs one calm
 * entrance (fade + small rise, app easing) and then holds perfectly still —
 * no loops, no pulse, no spinners, no progress bars, no status text.
 * A static hold beats a breathing loop on perf too: zero repaint cost
 * while visible, however long the cold start takes.
 */
export function AuthLoadingScreen() {
  const reduceMotion = useReducedMotion();

  return (
    <div
      role="status"
      aria-label="Loading Hafflix"
      className="hx-full-height fixed inset-0 z-50 flex items-center justify-center overflow-hidden select-none bg-[#0A0A0A]"
    >
      <p className="sr-only">Loading Hafflix</p>
      <motion.div
        aria-hidden="true"
        initial={{ opacity: 0, y: reduceMotion ? 0 : 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, ease: [0, 0, 0.2, 1] }}
        className="flex items-center justify-center px-8"
      >
        <Image
          src="/hafflix-logo.png"
          unoptimized
          alt=""
          width={640}
          height={181}
          priority
          className="h-9 w-auto object-contain sm:h-11 md:h-12"
        />
      </motion.div>
    </div>
  );
}
