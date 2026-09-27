"use client";

import { useQuery, useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { getViewerId } from "@/core/playback/watchState";

export interface ContinueItem {
  asset_id: string;
  position_seconds: number;
  duration_seconds: number;
  completed: boolean;
  updated_at: string;
  movie?: {
    title: string;
    posterUrl?: string | null;
    backdropUrl?: string | null;
    releaseYear?: number | null;
    runtimeMin?: number | null;
    synopsis?: string | null;
  };
}

/**
 * Reactive Continue Watching hook powered by Convex real-time subscriptions.
 * Zero polling, instant multi-tab sync, and persistent across Cloudflare tunnel restarts.
 */
export function useContinueWatching(enabled = true) {
  const viewerId = getViewerId();
  const convexItems = useQuery(
    api.continueWatching.list,
    enabled ? { userId: viewerId } : "skip"
  );

  const removeMutation = useMutation(api.continueWatching.remove);
  const restoreMutation = useMutation(api.continueWatching.restore);

  const items: ContinueItem[] = (convexItems ?? []).map((doc) => ({
    asset_id: doc.assetId,
    position_seconds: doc.position_seconds,
    duration_seconds: doc.duration_seconds,
    completed: doc.completed,
    updated_at: new Date(doc.updatedAt).toISOString(),
    movie: doc.movie,
  }));

  const remove = async (assetId: string) => {
    await removeMutation({ userId: viewerId, assetId });
  };

  const restore = async (item: ContinueItem) => {
    await restoreMutation({ userId: viewerId, assetId: item.asset_id });
  };

  return {
    items,
    isLoading: convexItems === undefined,
    remove,
    restore,
    reload: () => {},
  };
}
