"use client";

import { useEffect, useState } from "react";
import { CapabilityProbe } from "@/core/playback/CapabilityProbe";
import type { BrowserCapability } from "@/types/v3";

/**
 * Single cached capability probe per page load.
 *
 * Probing (decodingInfo, MIME checks, display queries) is device-level, not
 * element-level — every consumer (player attach, dialog badges, stats)
 * must share ONE result so tags and playback never disagree, and so a hung
 * probe can only ever cost one budget window no matter how many surfaces
 * mount. Probes run on a detached element; nothing ever plays through it.
 */
let cachedProbe: Promise<BrowserCapability> | null = null;

function fallbackCapability(): BrowserCapability {
  return {
    nativeHls: false,
    mse: typeof window !== "undefined" && "MediaSource" in window,
    h264: true,
    hevc: false,
    hdr: false,
    dolbyVisionP5: false,
    dolbyVisionP8: false,
    maxWidth: null,
    maxHeight: null,
    modeLabel: "MSE / hls.js",
    qualified: false,
  };
}

export function getProbedCapability(): Promise<BrowserCapability> {
  if (!cachedProbe) {
    cachedProbe =
      typeof document === "undefined"
        ? Promise.resolve(fallbackCapability())
        : CapabilityProbe.qualifyWithBudget(document.createElement("video")).catch(
            () => fallbackCapability()
          );
  }
  return cachedProbe;
}

export function useCapability(): {
  capability: BrowserCapability | null;
  probing: boolean;
} {
  const [capability, setCapability] = useState<BrowserCapability | null>(null);
  const [probing, setProbing] = useState(true);
  useEffect(() => {
    let cancelled = false;
    setProbing(true);
    void getProbedCapability().then((cap) => {
      if (cancelled) return;
      setCapability(cap);
      setProbing(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return { capability, probing };
}
