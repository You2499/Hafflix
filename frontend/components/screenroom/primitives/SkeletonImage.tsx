"use client";

import React, { useState } from "react";
import Image from "next/image";
import { useDecodedImgRef } from "@/lib/img-ready";

interface SkeletonImageProps {
  src: string;
  alt: string;
  sizes?: string;
  eager?: boolean;
  fetchPriority?: "high" | "low" | "auto";
  /** Defaults to object-center. Hero passes its 15%-biased position. */
  objectPosition?: string;
  /** Dim/saturate treatment for hero + preparing artwork. */
  dimmed?: boolean;
  dimmedClassName?: string;
  unoptimized?: boolean;
  /** Flat tone shown ONLY on load failure. Loading is transparent. */
  toneClassName?: string;
  imgClassName?: string;
  /**
   * Hold the photo back even after decode until the caller is ready —
   * used to reveal photo + title treatment in the same instant.
   * Defaults to true (reveal on decode).
   */
  reveal?: boolean;
  /** Slow cinematic dissolve for large hero surfaces. */
  slowFade?: boolean;
  onLoad?: () => void;
  onError?: () => void;
}

/**
 * Image loader with zero loading chrome: transparent while decoding, then
 * the photo dissolves over whatever sits beneath (page, card ring, text).
 * Images carry no animation, no wash, no bars — breathing lives solely in
 * the text bars. A decoded-cache guard resolves instantly-decoded art
 * (missed onLoad is what stranded modal deep-link refreshes). On failure
 * it settles to a flat tone: never a broken-glyph, never endless.
 */
export function SkeletonImage({
  src,
  alt,
  sizes = "100vw",
  eager = false,
  fetchPriority,
  objectPosition = "object-center",
  dimmed = false,
  dimmedClassName = "brightness-[0.70] saturate-[0.60]",
  unoptimized,
  toneClassName = "bg-[#141414]",
  imgClassName = "",
  reveal = true,
  slowFade = false,
  onLoad,
  onError,
}: SkeletonImageProps) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [prevSrc, setPrevSrc] = useState(src);
  if (src !== prevSrc) {
    setPrevSrc(src);
    setLoaded(false);
    setFailed(false);
  }
  const showPhoto = loaded && !failed && reveal;

  const handleReady = () => {
    if (loaded) return;
    setLoaded(true);
    onLoad?.();
  };
  const handleFail = () => {
    if (failed) return;
    setFailed(true);
    onError?.();
  };
  // Cache-hot art can decode before onLoad attaches — resolve on mount.
  const imgRef = useDecodedImgRef(handleReady, handleFail);

  return (
    <>
      {failed && (
        <div aria-hidden="true" className={`pointer-events-none absolute inset-0 ${toneClassName}`} />
      )}
      <Image
        ref={imgRef}
        src={src}
        alt={alt}
        fill
        sizes={sizes}
        loading={eager ? "eager" : "lazy"}
        fetchPriority={eager ? "high" : (fetchPriority ?? "auto")}
        decoding="async"
        draggable={false}
        unoptimized={unoptimized}
        onLoad={handleReady}
        onError={handleFail}
        className={`object-cover ${objectPosition} transition-opacity ease-out ${
          slowFade ? "duration-300" : "duration-150"
        } ${
          showPhoto ? "opacity-100" : "opacity-0"
        } ${dimmed ? dimmedClassName : ""} ${imgClassName}`}
      />
    </>
  );
}
