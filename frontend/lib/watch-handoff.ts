"use client";

import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useAuth } from "@/components/auth/AuthProvider";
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

export function prewarmTitle(assetId: string, playbackTicket?: string): void {
  // No ticket, no prewarm: the playback metadata endpoint requires Bearer
  // auth (the /media cookie is path-scoped and never sent to /api), so an
  // anonymous prefetch would only spray 401s. The watch page mints its own
  // ticket — skipping here costs one metadata round-trip at most.
  if (!playbackTicket) return;
  void preloadPlaybackSource(assetId, playbackTicket)?.catch(() => undefined);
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
 *
 * Ticket prewarm is fire-and-forget for the same reason: minting via Convex
 * must never block navigation. The watch page falls back to minting its own
 * ticket, so a lost race only costs one metadata fetch.
 */
export function usePlayTitle() {
  const router = useRouter();
  const { token } = useAuth();
  const createPlaybackTicket = useMutation(api.playback.createTicket);
  const [measuringId, setMeasuringId] = useState<string | null>(null);

  const play = useCallback((assetId: string, resumeAt?: number, force?: boolean) => {
    setMeasuringId(assetId);
    if (token) {
      void createPlaybackTicket({ authToken: token, assetId })
        .then(({ ticket }) => {
          try {
            if (typeof sessionStorage !== "undefined") {
              sessionStorage.setItem(`hafflix_ticket_${assetId}`, ticket);
            }
          } catch {
            // ignore
          }
          prewarmTitle(assetId, ticket);
          void probeTitleBandwidth(assetId, ticket).finally(() => {
            setMeasuringId((current) => (current === assetId ? null : current));
          });
        })
        .catch(() => {
          void probeTitleBandwidth(assetId).finally(() => {
            setMeasuringId((current) => (current === assetId ? null : current));
          });
        });
    } else {
      // Best-effort: warms the bandwidth cache, never blocks navigation.
      void probeTitleBandwidth(assetId)
        .catch(() => undefined)
        .finally(() => {
          setMeasuringId((current) => (current === assetId ? null : current));
        });
    }
    // Clear the spinner shortly after navigation even if the probe lingers.
    window.setTimeout(() => {
      setMeasuringId((current) => (current === assetId ? null : current));
    }, PROBE_BUDGET_MS);
    router.push(hrefForWatch(assetId, resumeAt, force));
  }, [router, token, createPlaybackTicket]);

  return { play, measuringId };
}
