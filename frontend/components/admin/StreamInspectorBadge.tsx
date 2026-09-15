import React from "react";
import { SubtitleStatus } from "@/types/admin";
import { MessageSquare, AlertTriangle } from "lucide-react";

interface StreamInspectorBadgeProps {
  subtitles?: SubtitleStatus;
}

export const StreamInspectorBadge: React.FC<StreamInspectorBadgeProps> = ({ subtitles }) => {
  if (!subtitles || subtitles.embedded_count === 0) {
    return (
      <span className="inline-flex items-center space-x-1 rounded bg-zinc-900 border border-zinc-800 px-2 py-0.5 text-[10px] font-mono text-zinc-400">
        <span>No embedded subtitles</span>
      </span>
    );
  }

  const textTracks = subtitles.embedded_tracks.filter((t) => t.is_text);
  const bitmapTracks = subtitles.embedded_tracks.filter((t) => t.is_bitmap);

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {textTracks.map((t) => (
        <span
          key={t.index}
          className="inline-flex items-center space-x-1 rounded bg-zinc-800 border border-zinc-700 px-1.5 py-0.5 text-[10px] font-mono text-zinc-200"
          title={`Stream #${t.index}: ${t.codec} (${t.title || "Untitled"})`}
        >
          <MessageSquare className="h-3 w-3 text-zinc-400" />
          <span>{t.language.toUpperCase()} [text/{t.codec}]</span>
        </span>
      ))}

      {bitmapTracks.map((t) => (
        <span
          key={t.index}
          className="inline-flex items-center space-x-1 rounded bg-amber-950/40 border border-amber-800/60 px-1.5 py-0.5 text-[10px] font-mono text-amber-300"
          title={`Stream #${t.index}: Bitmap ${t.codec}. Text extraction requires external companion SRT.`}
        >
          <AlertTriangle className="h-3 w-3 text-amber-400" />
          <span>{t.language.toUpperCase()} [{t.codec}] (Bitmap)</span>
        </span>
      ))}
    </div>
  );
};
