"use client";

import React from "react";

interface QualityMarksProps {
  resolution: string | null;
  dolbyVision: boolean;
  hdr: string | null;
  audioLabel?: string | null;
  wide?: boolean;
}

function Mark({ children }: { children: React.ReactNode }) {
  return (
    <span className="flex h-[18px] items-center rounded border border-white/[0.22] bg-black/[0.72] px-1.5 text-[10px] font-bold uppercase tracking-[0.06em] text-white">
      {children}
    </span>
  );
}

/** Top-left quality chips, max 2–3. Merges DV·HDR, suppresses SD. */
export function QualityMarks({ resolution, dolbyVision, hdr, audioLabel, wide }: QualityMarksProps) {
  const marks: React.ReactNode[] = [];
  if (resolution && (resolution.includes("2160") || resolution.includes("4K"))) {
    marks.push(<Mark key="res">4K</Mark>);
  }
  if (dolbyVision) {
    marks.push(<Mark key="dv">{hdr ? "DV·HDR" : "DV"}</Mark>);
  } else if (hdr) {
    marks.push(<Mark key="hdr">HDR</Mark>);
  }
  if (wide && audioLabel) {
    if (/atmos/i.test(audioLabel)) marks.push(<Mark key="audio">Atmos</Mark>);
    else {
      const surround = audioLabel.match(/(5\.1|7\.1)/)?.[1];
      if (surround) marks.push(<Mark key="audio">{surround}</Mark>);
    }
  }
  if (marks.length === 0) return null;
  return <div className="flex items-center gap-1">{marks.slice(0, 3)}</div>;
}
