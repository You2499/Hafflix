"use client";

import React, { useState, useRef, useEffect } from "react";
import { Info, X } from "lucide-react";
import type { LibraryAsset } from "@/types/v3";
import { useCapability } from "@/lib/capability";

interface DeviceQualificationCardProps {
  asset: LibraryAsset;
}

/**
 * Sleek, Low-Profile Playback Qualification Strip:
 * - NO giant 100px block eating modal space
 * - NO "Verified" text clutter
 * - Compact horizontal chip strip with status indicators
 * - Interactive popover breakdown on info click
 */
export function DeviceQualificationCard({ asset }: DeviceQualificationCardProps) {
  const { capability } = useCapability();
  const quality = asset.quality;
  const [showPopover, setShowPopover] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!showPopover) return;
    const handleDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setShowPopover(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowPopover(false);
    };
    document.addEventListener("mousedown", handleDown);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleDown);
      document.removeEventListener("keydown", handleKey);
    };
  }, [showPopover]);

  // 1. 4K Ultra HD
  const assetHas4K =
    (quality?.primaryWidth ?? 0) >= 3840 ||
    quality?.resolution?.includes("4K") ||
    quality?.resolution?.includes("2160");
  const deviceSupports4K = capability?.maxWidth != null ? capability.maxWidth >= 3840 : true;
  const is4KAvailable = assetHas4K && deviceSupports4K;

  // 2. HDR / Dolby Vision
  const hdrLabel = quality?.dolbyVision ? "Dolby Vision" : quality?.hdr ? "HDR" : "HDR";
  const isHdrAvailable = Boolean(
    quality?.dolbyVision
      ? capability?.dolbyVisionP8 || capability?.dolbyVisionP5
      : quality?.hdr && capability?.hdr,
  );

  // 3. 5.1 Surround Sound
  const assetHasSurround =
    (quality?.audioChannels != null && quality.audioChannels >= 6) ||
    quality?.audioLabel?.includes("5.1");
  const isSurroundAvailable = Boolean(assetHasSurround);

  // 4. Hardware Acceleration
  const isHwAccel = Boolean(
    capability?.hevcVerified || capability?.nativeHls || capability?.av1Verified,
  );

  const items = [
    {
      label: "4K",
      available: is4KAvailable,
      statusText: is4KAvailable ? "Available" : "Unavailable (1080p)",
      detail: is4KAvailable ? "Native 3840×2160 UHD stream" : "Downscaled to 1080p FHD",
    },
    {
      label: hdrLabel,
      available: isHdrAvailable,
      statusText: isHdrAvailable ? "Available" : "Unavailable (SDR)",
      detail: isHdrAvailable ? "Wide Color Gamut & HDR active" : "Standard Dynamic Range (SDR)",
    },
    {
      label: "5.1 Surround",
      available: isSurroundAvailable,
      statusText: isSurroundAvailable ? "Available" : "Unavailable (Stereo)",
      detail: isSurroundAvailable ? "6-channel discrete audio" : "Stereo 2.0 audio",
    },
    {
      label: "Hardware Acceleration",
      available: isHwAccel,
      statusText: isHwAccel ? "Active" : "Standard",
      detail: isHwAccel ? "GPU accelerated decoding" : "Software decoding",
    },
  ];

  return (
    <div className="relative inline-flex items-center" ref={popoverRef}>
      {/* Compact qualification strip */}
      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
        {items.map((item) => (
          <span
            key={item.label}
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-sans text-[11px] font-medium transition-colors ${
              item.available
                ? "bg-[#1C1C1C] text-[#D4D4D4] border border-white/10"
                : "bg-[#161616] text-[#666666] border border-white/[0.04]"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                item.available ? "bg-[#33D17A]" : "bg-[#555555]"
              }`}
              aria-hidden="true"
            />
            <span>{item.label}</span>
          </span>
        ))}

        {/* Subtle info popover button */}
        <button
          type="button"
          onClick={() => setShowPopover(!showPopover)}
          aria-label="Playback technical qualification details"
          aria-expanded={showPopover}
          className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#1C1C1C] text-[#8E8E8E] hover:text-white hover:bg-[#282828] border border-white/10 transition-colors"
        >
          <Info className="h-3 w-3" aria-hidden="true" />
        </button>
      </div>

      {/* Floating Popover Menu */}
      {showPopover && (
        <div
          role="dialog"
          aria-label="Playback capabilities"
          className="absolute left-0 bottom-full mb-2 z-50 w-72 sm:w-80 rounded-[16px] border border-[#2E2E2E] bg-[#181818] p-3.5 shadow-[0_16px_40px_rgba(0,0,0,0.9)] backdrop-blur-md"
        >
          <div className="flex items-center justify-between pb-2 mb-2.5 border-b border-white/[0.08]">
            <p className="font-sans text-[11px] font-semibold uppercase tracking-wider text-[#8E8E8E]">
              Device Playback Qualification
            </p>
            <button
              type="button"
              onClick={() => setShowPopover(false)}
              aria-label="Close"
              className="text-[#8E8E8E] hover:text-white transition-colors"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="space-y-2.5">
            {items.map((item) => (
              <div key={item.label} className="flex items-start justify-between text-xs">
                <div>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        item.available ? "bg-[#33D17A]" : "bg-[#555555]"
                      }`}
                    />
                    <span className="font-medium text-white">{item.label}</span>
                  </div>
                  <p className="text-[11px] text-[#8E8E8E] ml-3 mt-0.5">{item.detail}</p>
                </div>
                <span
                  className={`text-[11px] font-medium shrink-0 ml-2 ${
                    item.available ? "text-[#33D17A]" : "text-[#777777]"
                  }`}
                >
                  {item.statusText}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
