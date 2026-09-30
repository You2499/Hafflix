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
 *
 * `bare` renders just the centered mark (transparent, in-flow) for embedding
 * inside an animated parent — same mark, same geometry, no duplication.
 *
 * `instant` renders the full veil with a plain img mark (no motion, no
 * optimizer) for the pre-hydration gate — it paints during SSR HTML parse,
 * before any JS runs, so slow refreshes show brand instead of black.
 */
export function AuthLoadingScreen({ bare = false, instant = false }: { bare?: boolean; instant?: boolean }) {
  const reduceMotion = useReducedMotion();

  const mark = (
    <>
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
          alt=""
          width={640}
          height={181}
          priority
          className="h-9 w-auto object-contain sm:h-11 md:h-12"
        />
      </motion.div>
    </>
  );

  if (bare) return mark;

  if (instant) {
    const wash = [
      "radial-gradient(150% 110% at 50% 0%, color-mix(in srgb, rgb(250, 26, 18) 42%, transparent) 0%, color-mix(in srgb, rgb(250, 26, 18) 15%, transparent) 45%, transparent 72%)",
      "#0A0A0A",
    ].join(",");
    const mark = "h-9 w-auto object-contain px-8 sm:h-11 md:h-12";
    return (
      <div
        role="status"
        aria-label="Loading Hafflix"
        className="hx-full-height fixed inset-0 z-50 overflow-hidden select-none"
      >
        {/* Brand canvas — profile-selector handoff. Hidden by CSS for
            returning sessions (see .preveil-* rules). */}
        <div aria-hidden="true" className="preveil-red absolute inset-0 items-center justify-center" style={{ background: wash }}>
          <p className="sr-only">Loading Hafflix</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/hafflix-logo.png" alt="" width={640} height={181} draggable={false} className={mark} />
        </div>
        {/* Flat canvas — returning sessions skip every loader. No logo, no
            mock, no motion: the page background color, so hydration lands
            the live skeleton without any flash. */}
        <div aria-hidden="true" className="preveil-app absolute inset-0 bg-[#0A0A0A]" />
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-label="Loading Hafflix"
      className="hx-full-height fixed inset-0 z-50 flex items-center justify-center overflow-hidden select-none"
      style={{
        background: [
          "radial-gradient(150% 110% at 50% 0%, color-mix(in srgb, rgb(250, 26, 18) 42%, transparent) 0%, color-mix(in srgb, rgb(250, 26, 18) 15%, transparent) 45%, transparent 72%)",
          "#0A0A0A",
        ].join(","),
      }}
    >
      {mark}
    </div>
  );
}
