"use client";

import { useEffect, useState } from "react";
import { PlayerShell } from "@/components/player/PlayerShell";
import { ErrorState } from "@/components/resilience/ErrorState";
import type { PlaybackSource } from "@/types/v3";
import { fetchWithTimeout } from "@/lib/api-client";
import { getCachedPlaybackSource } from "@/lib/playback-cache";

export default function WatchPage({ params }: { params: Promise<{ assetId: string }> }) {
  const [assetId, setAssetId] = useState<string | null>(null);
  const [source, setSource] = useState<PlaybackSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusCode, setStatusCode] = useState<number | undefined>(undefined);

  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    void params.then(({ assetId: resolvedAssetId }) => {
      if (disposed) return;
      setAssetId(resolvedAssetId);

      const cachedPromise = getCachedPlaybackSource(resolvedAssetId);
      void cachedPromise;
      const dataPromise = fetchWithTimeout(
        `/api/v3/playback/${resolvedAssetId}`,
        { cache: "no-store", signal: controller.signal },
      )
        .then(async (response) => {
          if (response.status === 409) {
            setStatusCode(409);
            throw new Error("This title is still processing and is not playable yet.");
          }
          if (!response.ok) throw new Error("Unable to load playback metadata.");
          return (await response.json()) as PlaybackSource;
        });

      dataPromise
        .then((nextSource) => {
          if (!disposed) setSource(nextSource);
        })
        .catch((cause: unknown) => {
          if (cause instanceof DOMException && cause.name === "AbortError") return;
          if (!disposed) setError(cause instanceof Error ? cause.message : "Playback unavailable");
        });
    });
    return () => {
      disposed = true;
      controller.abort();
    };
  }, [params]);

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

  return <PlayerShell source={source} />;
}
