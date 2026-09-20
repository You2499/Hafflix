"use client";

import { useEffect, useState } from "react";
import { PlayerShell } from "@/components/player/PlayerShell";
import { ErrorState } from "@/components/resilience/ErrorState";
import type { PlaybackSource } from "@/types/v3";
import { getCachedPlaybackSource } from "@/lib/playback-cache";

export default function WatchPage({ params }: { params: Promise<{ assetId: string }> }) {
  const [assetId, setAssetId] = useState<string | null>(null);
  const [source, setSource] = useState<PlaybackSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusCode, setStatusCode] = useState<number | undefined>(undefined);

  useEffect(() => {
    let disposed = false;
    void params.then(({ assetId: resolvedAssetId }) => {
      if (disposed) return;
      setAssetId(resolvedAssetId);

      const cachedPromise = getCachedPlaybackSource(resolvedAssetId);
      // Never serve cached playback metadata: manifest URLs change after
      // re-transcode / re-publish and a stale ladder breaks ABR + stats.
      // The prewarm cache exists only to warm the HTTP cache, not to feed UI.
      void cachedPromise;
      const dataPromise = fetch(`/api/v3/playback/${resolvedAssetId}`, { cache: "no-store" })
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
          if (!disposed) setError(cause instanceof Error ? cause.message : "Playback unavailable");
        });
    });
    return () => { disposed = true; };
  }, [params]);

  if (error) {
    return (
      <main className="min-h-screen bg-obsidian p-6 sm:p-10 flex items-center justify-center">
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
      <main className="min-h-screen bg-obsidian flex items-center justify-center p-10 font-mono text-xs text-text-tertiary">
        Calibrating presentation timeline…
      </main>
    );
  }

  return <PlayerShell source={source} />;
}
