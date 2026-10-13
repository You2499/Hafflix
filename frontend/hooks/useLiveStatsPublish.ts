"use client";

import { useEffect, useRef } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { getPlaybackHandle } from "@/core/playback/playbackHandle";

/**
 * Viewer-side live-stats publisher for admin troubleshooting pulls.
 *
 * Zero traffic by default: the pull query runs only while the player reports
 * playing, and snapshots publish (every ~2s) only while an admin pull session
 * is live. The server additionally rejects publishes with no live session,
 * so a stale client can never stream uninvited.
 */
export function useLiveStatsPublish(
  viewerId: string,
  videoRef: React.RefObject<HTMLVideoElement | null>,
  isPlaying: boolean,
) {
  const pull = useQuery(
    api.liveStats.activePull,
    viewerId && isPlaying ? { userId: viewerId } : "skip",
  );
  const publish = useMutation(api.liveStats.publish);
  const lastPubAt = useRef(0);

  useEffect(() => {
    if (!pull || !isPlaying || !viewerId) return;
    const timer = window.setInterval(() => {
      if (Date.now() - lastPubAt.current < 2000) return;
      const video = videoRef.current;
      if (!video || video.paused) return;
      let snap: unknown = null;
      let levels: unknown = null;
      try {
        const handle = getPlaybackHandle(video);
        snap = handle?.getSnapshot() ?? null;
        levels = typeof handle?.getLevels === "function" ? handle.getLevels() : null;
      } catch {
        return;
      }
      if (!snap) return;
      let fwd = 0;
      let back = 0;
      let bufferedTotal = 0;
      try {
        for (let i = 0; i < video.buffered.length; i += 1) {
          const s = video.buffered.start(i);
          const e = video.buffered.end(i);
          bufferedTotal += e - s;
          if (s <= video.currentTime && e >= video.currentTime) {
            fwd = e - video.currentTime;
            back = video.currentTime - s;
          }
        }
      } catch {
        // ranges stay zero
      }
      let decoded: number | null = null;
      let dropped: number | null = null;
      try {
        if (typeof video.getVideoPlaybackQuality === "function") {
          const q = video.getVideoPlaybackQuality();
          decoded = q.totalVideoFrames;
          dropped = q.droppedVideoFrames;
        }
      } catch {
        // unavailable
      }
      let peakCap: number | null = null;
      try {
        peakCap =
          (video as unknown as { webkitPreferredPeakBitRate?: number })
            .webkitPreferredPeakBitRate ?? null;
      } catch {
        peakCap = null;
      }
      const payload = JSON.stringify({
        snap,
        levels,
        meta: {
          playhead: video.currentTime,
          duration: Number.isFinite(video.duration) ? video.duration : null,
          videoWidth: video.videoWidth,
          videoHeight: video.videoHeight,
          clientWidth: video.clientWidth,
          clientHeight: video.clientHeight,
          dpr: typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
          screenWidth: typeof window !== "undefined" && window.screen ? window.screen.width : null,
          screenHeight: typeof window !== "undefined" && window.screen ? window.screen.height : null,
          fwd,
          back,
          bufferedTotal,
          decoded,
          dropped,
          peakCap,
        },
        at: Date.now(),
      });
      lastPubAt.current = Date.now();
      publish({ userId: viewerId, payload }).catch(() => undefined);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [pull?.expiresAt, isPlaying, viewerId, videoRef, publish]);
}
