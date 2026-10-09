"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { PlayerShell } from "@/components/player/PlayerShell";
import { ErrorState } from "@/components/resilience/ErrorState";
import type { PlaybackSource } from "@/types/v3";
import { fetchWithTimeout } from "@/lib/api-client";
import { getCachedPlaybackSource } from "@/lib/playback-cache";
import { probeTitleBandwidth } from "@/lib/network-probe";
import { useAuth } from "@/components/auth/AuthProvider";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";

const TICKET_RENEW_INTERVAL_MS = 5 * 60 * 60 * 1000; // Renew at 5h before 6h expiry

export default function WatchPage({ params }: { params: Promise<{ assetId: string }> }) {
  const [assetId, setAssetId] = useState<string | null>(null);
  const [source, setSource] = useState<PlaybackSource | null>(null);
  const [playbackTicket, setPlaybackTicket] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusCode, setStatusCode] = useState<number | undefined>(undefined);
  const { token } = useAuth();
  const createPlaybackTicket = useMutation(api.playback.createTicket);

  const lastTicketMintedAtRef = useRef<number>(Date.now());
  const isRenewingRef = useRef<boolean>(false);

  const renewTicket = useCallback(async (currentAssetId: string) => {
    if (!token || isRenewingRef.current) return;
    try {
      isRenewingRef.current = true;
      const { ticket } = await createPlaybackTicket({
        authToken: token,
        assetId: currentAssetId,
      });
      setPlaybackTicket(ticket);
      try {
        if (typeof sessionStorage !== "undefined") {
          sessionStorage.setItem(`hafflix_ticket_${currentAssetId}`, ticket);
        }
      } catch {
        // ignore
      }
      // Pinging playback with the fresh Bearer ticket updates the HttpOnly
      // `hafflix_playback` cookie with a fresh 6-hour Max-Age.
      await fetchWithTimeout(`/api/v3/playback/${currentAssetId}`, {
        cache: "no-store",
        credentials: "include",
        headers: { Authorization: `Bearer ${ticket}` },
      });
      lastTicketMintedAtRef.current = Date.now();
    } catch (cause) {
      console.warn("Failed to renew playback ticket:", cause);
    } finally {
      isRenewingRef.current = false;
    }
  }, [token, createPlaybackTicket]);

  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    let renewTimer: ReturnType<typeof setInterval> | null = null;
    let onVisibilityChange: (() => void) | null = null;

    void params.then(({ assetId: resolvedAssetId }) => {
      if (disposed) return;
      setAssetId(resolvedAssetId);

      if (!token) {
        setError("Playback authorization required. Please sign in.");
        setStatusCode(401);
        return;
      }

      // Schedule proactive ticket & cookie renewal before 6h expiry
      renewTimer = setInterval(() => {
        void renewTicket(resolvedAssetId);
      }, TICKET_RENEW_INTERVAL_MS);

      // On tab resume after sleep/background, refresh if nearing expiry
      onVisibilityChange = () => {
        if (document.visibilityState === "visible") {
          const elapsed = Date.now() - lastTicketMintedAtRef.current;
          if (elapsed >= TICKET_RENEW_INTERVAL_MS) {
            void renewTicket(resolvedAssetId);
          }
        }
      };
      document.addEventListener("visibilitychange", onVisibilityChange);

      // Click-path prewarm (usePlayTitle) may have already populated the
      // cache with a ticket-minted fetch — reuse it, else mint and fetch.
      const cached = getCachedPlaybackSource(resolvedAssetId);
      if (cached) {
        try {
          if (typeof sessionStorage !== "undefined") {
            const saved = sessionStorage.getItem(`hafflix_ticket_${resolvedAssetId}`);
            if (saved) {
              setPlaybackTicket(saved);
              void probeTitleBandwidth(resolvedAssetId, saved);
            }
          }
        } catch {
          // ignore
        }
      }
      const dataPromise = (cached
        ? Promise.resolve(cached)
        : createPlaybackTicket({
            authToken: token,
            assetId: resolvedAssetId,
          }).then(({ ticket }) => {
            setPlaybackTicket(ticket);
            try {
              if (typeof sessionStorage !== "undefined") {
                sessionStorage.setItem(`hafflix_ticket_${resolvedAssetId}`, ticket);
              }
            } catch {
              // ignore
            }
            void probeTitleBandwidth(resolvedAssetId, ticket);
            lastTicketMintedAtRef.current = Date.now();
            return fetchWithTimeout(
              `/api/v3/playback/${resolvedAssetId}`,
              {
                cache: "no-store",
                credentials: "include",
                signal: controller.signal,
                headers: { Authorization: `Bearer ${ticket}` },
              },
            ).then(async (response) => {
              if (response.status === 409) {
                setStatusCode(409);
                throw new Error("This title is still processing and is not playable yet.");
              }
              if (response.status === 401) {
                setStatusCode(401);
                throw new Error("Playback authorization required. Please sign in again.");
              }
              if (!response.ok) throw new Error("Unable to load playback metadata.");
              return (await response.json()) as PlaybackSource;
            });
          })
      );

      dataPromise
        .then((nextSource) => {
          if (!disposed) setSource(nextSource);
        })
        .catch((cause: unknown) => {
          if (cause instanceof DOMException && cause.name === "AbortError") return;
          if (!disposed) {
            setError(cause instanceof Error ? cause.message : "Playback unavailable");
            setStatusCode((prev) => prev ?? 500);
          }
        });
    });

    return () => {
      disposed = true;
      controller.abort();
      if (renewTimer) clearInterval(renewTimer);
      if (onVisibilityChange) document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [params, token, createPlaybackTicket, renewTicket]);

  if (error) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#0A0A0A] p-6 font-sans sm:p-10">
        <ErrorState
          title="Playback Status"
          message={error}
          statusCode={statusCode}
          assetId={assetId ?? undefined}
        />
      </main>
    );
  }

  if (!assetId || !source) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-6 bg-[#0A0A0A] p-10 font-sans">
        <p role="status" className="sr-only">
          Loading playback
        </p>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/hafflix-logo.png"
          alt=""
          aria-hidden="true"
          width={640}
          height={181}
          draggable={false}
          className="h-9 w-auto"
        />
        <div aria-hidden="true" className="h-[2px] w-48 overflow-hidden rounded-full bg-[#1C1C1C]">
          <div className="h-full w-1/3 rounded-full bg-[#E60023]" />
        </div>
      </main>
    );
  }

  return <PlayerShell source={source} playbackTicket={playbackTicket ?? undefined} />;
}
