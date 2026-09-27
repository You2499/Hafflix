"use client";

import React from "react";
import Image from "next/image";

/**
 * Hafflix cinema loading screen.
 * Logo-only on a flat canvas: the wordmark breathes (opacity + scale).
 * No progress bars, no spinners, no rotating elements, no glow, no status text.
 */
export function AuthLoadingScreen() {
  return (
    <div
      role="status"
      aria-label="Loading Hafflix"
      className="hx-full-height fixed inset-0 z-50 flex items-center justify-center overflow-hidden bg-[#0A0A0A] select-none"
    >
      <p className="sr-only">Loading Hafflix</p>
      <div aria-hidden="true" className="hx-logo-breathe flex items-center justify-center px-8">
        <Image
          src="/hafflix-logo.png"
          alt=""
          width={640}
          height={181}
          priority
          className="h-9 w-auto object-contain sm:h-11 md:h-12"
        />
      </div>

      <style jsx global>{`
        @keyframes hxLogoBreathe {
          0%,
          100% {
            opacity: 0.62;
            transform: scale(0.985);
          }
          50% {
            opacity: 1;
            transform: scale(1);
          }
        }
        .hx-logo-breathe {
          animation: hxLogoBreathe 2.8s ease-in-out infinite;
          will-change: opacity, transform;
        }
      `}</style>
    </div>
  );
}
