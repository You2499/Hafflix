"use client";

import React, { useCallback, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, RotateCcw } from "lucide-react";
import { motion } from "framer-motion";
import { useAdaptiveTint } from "@/hooks/useAdaptiveTint";
import { optimizedTreatment } from "@/lib/treatment";
import { recordPlayerExit } from "@/lib/spotlight-session";

export interface PostPlaybackOutroProps {
  movie: {
    assetId?: string;
    title: string;
    backdropUrl?: string | null;
    posterUrl?: string | null;
    titleTreatmentUrl?: string | null;
    backdropTint?: string | null;
    posterTint?: string | null;
    tintColor?: string | null;
  };
  onReplay?: () => void;
}

function colorWithAlpha(color: string, alpha: number): string {
  if (!color) return `rgba(230, 0, 35, ${alpha})`;
  const trimmed = color.trim();
  if (trimmed.startsWith("#")) {
    let hex = trimmed.slice(1);
    if (hex.length === 3) {
      hex = hex.split("").map((c) => c + c).join("");
    }
    if (hex.length >= 6) {
      const r = parseInt(hex.substring(0, 2), 16);
      const g = parseInt(hex.substring(2, 4), 16);
      const b = parseInt(hex.substring(4, 6), 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
      }
    }
  }
  if (trimmed.startsWith("rgb")) {
    const parts = trimmed.match(/\d+/g);
    if (parts && parts.length >= 3) {
      return `rgba(${parts[0]}, ${parts[1]}, ${parts[2]}, ${alpha})`;
    }
  }
  return trimmed;
}

export function PostPlaybackOutro({ movie, onReplay }: PostPlaybackOutroProps) {
  const router = useRouter();
  const [treatmentFailed, setTreatmentFailed] = useState(false);

  const hasBackdrop = Boolean(movie.backdropUrl);
  const coverUrl = movie.backdropUrl || movie.posterUrl || null;
  const clientTint = useAdaptiveTint(coverUrl);
  const effectiveTint =
    movie.backdropTint || movie.posterTint || movie.tintColor || clientTint || null;

  const treatmentUrl =
    movie.titleTreatmentUrl && !movie.titleTreatmentUrl.startsWith("/api/v3/assets/")
      ? movie.titleTreatmentUrl
      : movie.assetId
        ? `/media/${movie.assetId}/title-treatment.png`
        : null;

  const handleBackToHome = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      if (movie.assetId) {
        recordPlayerExit(movie.assetId);
      }
      if (typeof document !== "undefined" && document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
      router.push("/");
    },
    [router, movie.assetId],
  );

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
      className="absolute inset-0 z-30 flex flex-col justify-between overflow-hidden bg-[#0A0A0A] select-none [isolation:isolate]"
      role="dialog"
      aria-modal="true"
      aria-label={`Completed: ${movie.title}`}
    >
      {/* Layer 0: Spotlight Cover Background */}
      {coverUrl && (
        hasBackdrop ? (
          <motion.div
            initial={{ scale: 1.06, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ duration: 1.3, ease: [0.16, 1, 0.3, 1] }}
            className="absolute inset-0 z-0 pointer-events-none"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={coverUrl}
              alt=""
              aria-hidden="true"
              className="h-full w-full object-cover object-center"
            />
          </motion.div>
        ) : (
          <motion.div
            initial={{ scale: 1.15, opacity: 0 }}
            animate={{ scale: 1.08, opacity: 0.35 }}
            transition={{ duration: 1.4, ease: [0.16, 1, 0.3, 1] }}
            className="absolute inset-0 z-0 pointer-events-none overflow-hidden"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={coverUrl}
              alt=""
              aria-hidden="true"
              className="h-full w-full object-cover object-center blur-2xl saturate-150"
            />
          </motion.div>
        )
      )}

      {/* Layer 1: Ambient Backdrop Scrims (kept light so the cover shows;
          top shields the brand bar, bottom carries the action buttons) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-10 bg-gradient-to-b from-black/60 via-black/20 to-black/60"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-10 bg-[#0A0A0A]/15"
      />

      {/* Layer 2A: Dramatic Rising Curtain Wash derived from Spotlight Tint */}
      {effectiveTint && (
        <motion.div
          initial={{ y: "100%", opacity: 0 }}
          animate={{ y: "0%", opacity: 0.5 }}
          transition={{ duration: 0.95, ease: [0.16, 1, 0.3, 1] }}
          style={{
            background: `linear-gradient(to top, ${colorWithAlpha(effectiveTint, 0.5)} 0%, ${colorWithAlpha(effectiveTint, 0.28)} 35%, ${colorWithAlpha(effectiveTint, 0.08)} 70%, transparent 100%)`,
          }}
          className="pointer-events-none absolute inset-x-0 bottom-0 h-[85%] z-20 mix-blend-screen will-change-transform"
          aria-hidden="true"
        />
      )}

      {/* Layer 2B: Atmospheric Radial Surge derived from Tint */}
      {effectiveTint && (
        <motion.div
          initial={{ scaleY: 0.4, opacity: 0, y: "40%" }}
          animate={{ scaleY: 1, opacity: 0.35, y: "0%" }}
          transition={{ duration: 1.15, ease: [0.16, 1, 0.3, 1], delay: 0.05 }}
          style={{
            background: `radial-gradient(ellipse 110% 80% at 50% 90%, ${colorWithAlpha(effectiveTint, 0.45)} 0%, ${colorWithAlpha(effectiveTint, 0.18)} 50%, transparent 80%)`,
          }}
          className="pointer-events-none absolute inset-0 z-20 mix-blend-screen will-change-transform"
          aria-hidden="true"
        />
      )}

      {/* Layer 2C: Ambient Horizon Glow Drift */}
      {effectiveTint && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 0.2 }}
          transition={{ duration: 1.3, delay: 0.15, ease: "easeOut" }}
          style={{
            background: `linear-gradient(to top, ${colorWithAlpha(effectiveTint, 0.35)} 0%, transparent 50%)`,
          }}
          className="pointer-events-none absolute inset-0 z-20 mix-blend-screen"
          aria-hidden="true"
        />
      )}

      {/* Layer 3: Top Navigation Bar with Hafflix Logo (Matches homepage coordinates exactly) */}
      <header
        className="relative top-0 z-40 w-full pt-4"
        style={{ isolation: "isolate" }}
      >
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.1, ease: [0.16, 1, 0.3, 1] }}
          className="flex h-16 w-full items-center justify-between gap-3 px-5 sm:gap-4 sm:px-8 md:px-10 lg:px-12 xl:px-14 will-change-transform"
        >
          <Link
            href="/"
            onClick={handleBackToHome}
            aria-label="Hafflix home"
            className="rounded-md transition-opacity hover:opacity-85 shrink-0 outline-none"
          >
            <Image
              src="/hafflix-logo.png"
              unoptimized
              alt="Hafflix"
              width={640}
              height={181}
              priority
              decoding="async"
              className="h-6 w-auto"
            />
          </Link>
        </motion.div>
      </header>

      {/* Layer 4: Center Title Treatment (Swipe-Up & Fade Reveal with stable layout height and diffuse shadow) */}
      <motion.main
        initial={{ opacity: 0, y: 24, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.7, delay: 0.18, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-30 flex flex-1 flex-col items-center justify-center px-6 py-8 will-change-transform"
      >
        <div
          className="flex h-36 sm:h-52 md:h-64 lg:h-72 w-full max-w-4xl items-center justify-center"
          style={{
            filter:
              "drop-shadow(0 2px 10px rgba(0, 0, 0, 0.20)) drop-shadow(0 14px 28px rgba(0, 0, 0, 0.32)) drop-shadow(0 36px 64px rgba(0, 0, 0, 0.42))",
          }}
        >
          {treatmentUrl && !treatmentFailed ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={optimizedTreatment(treatmentUrl, 640) || treatmentUrl}
              alt={movie.title}
              onError={() => setTreatmentFailed(true)}
              className="max-h-[160px] sm:max-h-[220px] md:max-h-[280px] lg:max-h-[340px] w-auto max-w-[85vw] sm:max-w-[75vw] md:max-w-[65vw] object-contain"
            />
          ) : (
            <h1
              className="max-w-3xl text-center font-display text-4xl font-bold tracking-tight text-white sm:text-6xl md:text-7xl"
              style={{
                textShadow:
                  "0 2px 10px rgba(0, 0, 0, 0.25), 0 14px 28px rgba(0, 0, 0, 0.35), 0 36px 64px rgba(0, 0, 0, 0.45)",
              }}
            >
              {movie.title}
            </h1>
          )}
        </div>
      </motion.main>

      {/* Layer 5: Bottom Navigation Action Cluster */}
      <motion.footer
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.65, delay: 0.28, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-30 flex flex-col items-center justify-center px-6 pb-12 sm:pb-16 will-change-transform"
      >
        <div className="flex flex-wrap items-center justify-center gap-3.5">
          {/* Primary CTA: Back to Home with ArrowLeft icon */}
          <Link
            href="/"
            onClick={handleBackToHome}
            className="inline-flex h-11 sm:h-12 items-center justify-center gap-2 rounded-[8px] bg-white px-7 sm:px-8 font-display text-xs sm:text-sm font-semibold text-black shadow-2xl transition-all duration-200 hover:bg-[#E8E8E8] hover:scale-105 active:scale-95"
          >
            <ArrowLeft className="h-4 w-4 stroke-[2.5]" />
            <span>Home</span>
          </Link>

          {/* Secondary Action: Watch Again with Rewatch RotateCcw icon */}
          {onReplay && (
            <button
              type="button"
              onClick={onReplay}
              className="inline-flex h-11 sm:h-12 items-center justify-center gap-2 rounded-[8px] border border-[#383838] bg-[#1C1C1C]/90 backdrop-blur-md px-5 sm:px-6 font-display text-xs sm:text-sm font-semibold text-white transition-all duration-200 hover:bg-[#2A2A2A] hover:border-white/30 hover:scale-105 active:scale-95"
            >
              <RotateCcw className="h-4 w-4 stroke-[2.2]" />
              <span>Watch Again</span>
            </button>
          )}
        </div>
      </motion.footer>
    </motion.div>
  );
}
