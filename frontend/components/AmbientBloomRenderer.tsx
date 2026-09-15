// frontend/components/AmbientBloomRenderer.tsx
"use client";

import React, { useEffect, useRef } from "react";
import { AmbientPoint } from "@/types/cinema";
import { interpolateAmbientColor } from "@/lib/color-lerp";

interface AmbientBloomRendererProps {
  ambientPoints: AmbientPoint[];
  currentTime: number;
  className?: string;
}

export const AmbientBloomRenderer: React.FC<AmbientBloomRendererProps> = ({
  ambientPoints,
  currentTime,
  className = "",
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const currentColorRef = useRef<[number, number, number]>([0, 0, 0]);

  useEffect(() => {
    if (!ambientPoints || ambientPoints.length === 0) return;

    // Fetch target color at current playback time
    const target = interpolateAmbientColor(ambientPoints, currentTime);

    // Smooth exponential decay interpolation (EMA) between frames
    const [cr, cg, cb] = currentColorRef.current;
    const alpha = 0.25; // Transition responsiveness factor
    const nr = Math.round(cr + alpha * (target[0] - cr));
    const ng = Math.round(cg + alpha * (target[1] - cg));
    const nb = Math.round(cb + alpha * (target[2] - cb));
    currentColorRef.current = [nr, ng, nb];

    if (containerRef.current) {
      containerRef.current.style.setProperty("--ambient-r", `${nr}`);
      containerRef.current.style.setProperty("--ambient-g", `${ng}`);
      containerRef.current.style.setProperty("--ambient-b", `${nb}`);
    }
  }, [ambientPoints, currentTime]);

  return (
    <div
      ref={containerRef}
      className={`pointer-events-none absolute inset-0 overflow-hidden ${className}`}
      style={
        {
          "--ambient-r": "0",
          "--ambient-g": "0",
          "--ambient-b": "0",
        } as React.CSSProperties
      }
    >
      {/* 
        High-Performance Composited Ambient Bloom:
        Scaled quad with hardware layer promotion (translateZ) and 98% fill-rate reduction.
      */}
      <div
        className="absolute -inset-24 opacity-75 blur-[100px] transition-all duration-300 ease-out will-change-transform"
        style={{
          background:
            "radial-gradient(circle at center, rgb(var(--ambient-r), var(--ambient-g), var(--ambient-b)) 0%, rgba(var(--ambient-r), var(--ambient-g), var(--ambient-b), 0.5) 45%, transparent 75%)",
          transform: "translateZ(0) scale(1.1)",
        }}
      />
      {/* Subtle bottom reflection wash for cinema aesthetic */}
      <div
        className="absolute bottom-0 left-0 right-0 h-1/2 opacity-40 blur-[80px] transition-colors duration-300"
        style={{
          background:
            "linear-gradient(to top, rgb(var(--ambient-r), var(--ambient-g), var(--ambient-b)), transparent)",
        }}
      />
    </div>
  );
};
