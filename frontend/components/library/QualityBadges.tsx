import type { QualityBadges as Quality } from "@/types/v3";

export function QualityBadges({ quality }: { quality: Quality }) {
  const badges = [quality.resolution, quality.hdr, quality.dolbyVision ? "DV" : null, quality.audioLabel, quality.fps ? `${quality.fps}fps` : null].filter(Boolean) as string[];
  return <div className="flex flex-wrap gap-1.5">{badges.map((badge) => <span key={badge} className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-zinc-400">{badge}</span>)}</div>;
}
