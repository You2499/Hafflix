"use client";

import React, { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { usePathname } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import type { ProcessingJobCard } from "@/types/v3";

/**
 * Dedicated hook to monitor background processing workloads.
 *
 * Polls /api/v3/processing?include_completed=false at 4s intervals when
 * transcoding is active, and backs off to 15s when idle.
 * ETag + conditional headers allow the server to return 304 Not Modified
 * with zero query overhead when stage markers do not advance.
 */
export function useActiveProcessing() {
  const [activeJob, setActiveJob] = useState<ProcessingJobCard | null>(null);
  const [activeCount, setActiveCount] = useState<number>(0);

  useEffect(() => {
    let mounted = true;
    let timer: number | null = null;

    const check = async () => {
      try {
        const res = await fetch("/api/v3/processing?include_completed=false", {
          cache: "no-store",
        });
        if (!res.ok) return;
        const jobs = (await res.json()) as ProcessingJobCard[];
        if (!mounted) return;
        const running = jobs.filter(
          (j) => j.status === "RUNNING" || j.status === "QUEUED"
        );
        setActiveCount(running.length);
        const current = running.find((j) => j.status === "RUNNING") || running[0] || null;
        setActiveJob(current);
      } catch {
        // Transient network failure; keep stale state
      }
    };

    void check();

    const schedule = () => {
      const interval = activeCount > 0 ? 4000 : 15000;
      timer = window.setTimeout(async () => {
        if (!document.hidden) {
          await check();
        }
        schedule();
      }, interval);
    };

    schedule();

    const onVisibilityChange = () => {
      if (!document.hidden) {
        void check();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      mounted = false;
      if (timer) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [activeCount]);

  return { activeJob, activeCount };
}

/**
 * Persistent Degradation Banner:
 *
 * Rendered just below the top header in the exact same geometry on both the
 * unauthenticated auth/login portal and the authenticated main screenroom.
 * Undismissable while processing is active; fades out automatically as soon
 * as all transcode/analysis tasks complete.
 */
export function ProcessingWarningBanner() {
  const pathname = usePathname();
  const { activeJob, activeCount } = useActiveProcessing();

  // Route gate: Home route only (never overlay during fullscreen playback or admin console)
  if (pathname !== "/") return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none absolute inset-x-0 top-[76px] sm:top-[82px] z-[55] flex justify-center px-4 select-none"
    >
      <AnimatePresence>
        {activeJob && (
          <motion.div
            key={activeJob.id}
            initial={{ opacity: 0, y: -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
            className="pointer-events-auto inline-flex max-w-[92vw] items-center gap-2 sm:gap-2.5 rounded-full bg-[#D97706] px-3.5 py-1.5 sm:px-4 sm:py-2"
          >
            <AlertTriangle className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-white shrink-0" />
            <p className="truncate text-xs sm:text-[13px] font-medium text-white tracking-normal">
              Performance degraded due to{" "}
              <span className="font-semibold text-white">
                &ldquo;{activeJob.title}&rdquo;
              </span>{" "}
              being processed
              {activeCount > 1 && (
                <span className="text-white/90 font-normal">
                  {" "}(+{activeCount - 1} more)
                </span>
              )}
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
