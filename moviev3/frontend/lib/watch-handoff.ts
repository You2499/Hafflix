"use client";

import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { preloadPlaybackSource } from "@/lib/playback-cache";
import { probeTitleBandwidth } from "@/lib/network-probe";

/** Single owner of watch navigation + prewarm pairing. */
export function hrefForWatch(assetId: string, resumeAt?: number): string {
  const params = new URLSearchParams({ autoplay: "1" });
  if (resumeAt != null && resumeAt > 0) params.set("t", String(Math.floor(resumeAt)));
  return `/watch/${assetId}?${params.toString()}`;
}

export function prewarmTitle(assetId: string): void {
  preloadPlaybackSource(assetId);
}

const PROBE_BUDGET_MS = 2500;

/**
 * Measure this title's real throughput, then navigate. The modal usually
 * pre-probed already (cached), making this instant; direct Play clicks
 * spend at most one budgeted measurement so the opening rung is right.
 */
export function usePlayTitle() {
  const router = useRouter();
  const [measuringId, setMeasuringId] = useState<string | null>(null);

  const play = useCallback((assetId: string, resumeAt?: number) => {
    let cancelled = false;
    setMeasuringId(assetId);
    prewarmTitle(assetId);
    void Promise.race([
      probeTitleBandwidth(assetId),
      new Promise((resolve) => window.setTimeout(resolve, PROBE_BUDGET_MS)),
    ])
      .catch(() => undefined)
      .finally(() => {
        if (cancelled) return;
        setMeasuringId(null);
        router.push(hrefForWatch(assetId, resumeAt));
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  return { play, measuringId };
}
