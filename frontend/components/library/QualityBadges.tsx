import type { QualityBadges as Quality } from "@/types/v3";

export function QualityBadges({ quality }: { quality: Quality }) {
  const badges = [quality.resolution, quality.hdr, quality.dolbyVision ? "DV" : null, quality.audioLabel, quality.fps ? `${quality.fps}fps` : null].filter(Boolean) as string[];
  return <div className="flex flex-wrap gap-1.5">{badges.map((badge) => <span key={badge} className="rounded bg-[#222222] px-1.5 py-0.5 font-sans text-[10px] font-semibold uppercase tracking-[0.06em] text-white">{badge}</span>)}</div>;
}
