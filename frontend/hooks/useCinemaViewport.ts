// frontend/hooks/useCinemaViewport.ts
"use client";

import { useState, useEffect, useCallback, RefObject } from "react";

export type AspectRatioMode = "native" | "scope";

export interface CinemaViewportMetrics {
  scale: number;
  viewportAspect: number;
  videoAspect: number;
  isBlackBarEliminated: boolean;
  transformStyle: React.CSSProperties;
}

export function useCinemaViewport(videoRef: RefObject<HTMLVideoElement | null>) {
  const [aspectMode, setAspectMode] = useState<AspectRatioMode>("native");
  const [metrics, setMetrics] = useState<CinemaViewportMetrics>({
    scale: 1.0,
    viewportAspect: 16 / 9,
    videoAspect: 16 / 9,
    isBlackBarEliminated: false,
    transformStyle: { transform: "scale(1.0)", transformOrigin: "center center" },
  });

  const recalculate = useCallback(() => {
    if (typeof window === "undefined") return;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const vAspect = vw / vh;

    const video = videoRef.current;
    const vidW = video?.videoWidth || 1920;
    const vidH = video?.videoHeight || 1080;
    const vidAspect = vidW / vidH;

    let targetScale = 1.0;

    if (aspectMode === "scope") {
      // 2.39:1 Anamorphic Scope Mode: scale up to fill screen, eliminating letterbox/pillarbox
      if (vidAspect > vAspect) {
        // Video is wider than display -> scale by height
        targetScale = vidAspect / vAspect;
      } else {
        // Display is wider than video -> scale by width
        targetScale = vAspect / vidAspect;
      }
    } else {
      // Native Mode: Uniform contain (scale = 1.0)
      targetScale = 1.0;
    }

    setMetrics({
      scale: targetScale,
      viewportAspect: vAspect,
      videoAspect: vidAspect,
      isBlackBarEliminated: aspectMode === "scope",
      transformStyle: {
        transform: `scale(${targetScale.toFixed(4)})`,
        transformOrigin: "center center",
        transition: "transform 400ms cubic-bezier(0.16, 1, 0.3, 1)",
      },
    });
  }, [aspectMode, videoRef]);

  useEffect(() => {
    recalculate();
    window.addEventListener("resize", recalculate);
    const video = videoRef.current;
    if (video) {
      video.addEventListener("loadedmetadata", recalculate);
    }
    return () => {
      window.removeEventListener("resize", recalculate);
      if (video) video.removeEventListener("loadedmetadata", recalculate);
    };
  }, [recalculate, videoRef]);

  const toggleAspectMode = useCallback(() => {
    setAspectMode((prev) => (prev === "native" ? "scope" : "native"));
  }, []);

  return {
    aspectMode,
    setAspectMode,
    toggleAspectMode,
    metrics,
  };
}
