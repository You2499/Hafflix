"use client";

import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { preloadPlaybackSource } from "@/lib/playback-cache";
import { probeTitleBandwidth } from "@/lib/network-probe";

/** Single owner of watch navigation + prewarm pairing. */
export function hrefForWatch(assetId: string, resumeAt?: number, force?: boolean) {
  const params = new URLSearchParams({ autoplay: "1" });
  if (resumeAt != null && resumeAt > 0) params.set("t", String(Math.floor(resumeAt)));
  // force: the link target wins over the saved row at hydration. Normal
  // resumes must NOT set this — the server row stays authoritative there.
  if (force) params.set("force", "1");
  return `/watch/${assetId}?${params.toString()}`;
}

export function prewarmTitle(assetId: string): void {
  preloadPlaybackSource(assetId);
}

const PROBE_BUDGET_MS = 2500;

/**
 * Navigate immediately, then measure in the background. The old
 * Promise.race held navigation up to 2.5s for the bandwidth probe, burning
 * Chrome's transient user-activation window — by the time the watch page
 * called video.play() the gesture had decayed and autoplay was
 * policy-blocked (fresh profiles / new origins have no engagement credit).
 * The probe result lives in a short-TTL cache the player consults at
 * attach time, so background measurement loses nothing.
 */
export function usePlayTitle() {
  const router = useRouter();
  const [measuringId, setMeasuringId] = useState<string | null>(null);

  const play = useCallback((assetId: string, resumeAt?: number, force?: boolean) => {
    setMeasuringId(assetId);
    prewarmTitle(assetId);
    // Best-effort: warms the bandwidth cache, never blocks navigation.
    void probeTitleBandwidth(assetId)
      .catch(() => undefined)
      .finally(() => {
        setMeasuringId((current) => (current === assetId ? null : current));
      });
    // Clear the spinner shortly after navigation even if the probe lingers.
    window.setTimeout(() => {
      setMeasuringId((current) => (current === assetId ? null : current));
    }, PROBE_BUDGET_MS);
    router.push(hrefForWatch(assetId, resumeAt, force));
  }, [router]);

  return { play, measuringId };
}
