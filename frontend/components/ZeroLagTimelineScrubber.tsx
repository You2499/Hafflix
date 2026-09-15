// frontend/components/ZeroLagTimelineScrubber.tsx
"use client";

import React, { useRef, useState, useEffect } from "react";
import { SceneCue } from "@/types/cinema";

interface ThumbnailCue {
  start: number;
  end: number;
  url: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ZeroLagTimelineScrubberProps {
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  scenes?: SceneCue[];
  thumbnailsVttUrl?: string;
  onSeek: (seconds: number) => void;
  className?: string;
}

export const ZeroLagTimelineScrubber: React.FC<ZeroLagTimelineScrubberProps> = ({
  currentTime,
  duration,
  bufferedEnd,
  scenes = [],
  thumbnailsVttUrl,
  onSeek,
  className = "",
}) => {
  const barRef = useRef<HTMLDivElement | null>(null);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverX, setHoverX] = useState<number>(0);
  const [isHovering, setIsHovering] = useState(false);
  const [thumbnails, setThumbnails] = useState<ThumbnailCue[]>([]);

  // Parse thumbnails.vtt if available
  useEffect(() => {
    if (!thumbnailsVttUrl) return;

    fetch(thumbnailsVttUrl)
      .then((res) => res.text())
      .then((text) => {
        const lines = text.split("\n");
        const cues: ThumbnailCue[] = [];
        let currStart = 0;
        let currEnd = 0;

        const timeRegex = /(\d{2}:\d{2}:\d{2}\.\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}\.\d{3})/;
        const coordRegex = /(.*)#xywh=(\d+),(\d+),(\d+),(\d+)/;

        const parseTime = (tStr: string) => {
          const [h, m, s] = tStr.split(":");
          return parseFloat(h) * 3600 + parseFloat(m) * 60 + parseFloat(s);
        };

        for (const line of lines) {
          const tMatch = timeRegex.exec(line);
          if (tMatch) {
            currStart = parseTime(tMatch[1]);
            currEnd = parseTime(tMatch[2]);
          } else {
            const cMatch = coordRegex.exec(line);
            if (cMatch) {
              const rawUrl = cMatch[1].trim();
              const baseDir = thumbnailsVttUrl.substring(0, thumbnailsVttUrl.lastIndexOf("/") + 1);
              const resolvedUrl = rawUrl.startsWith("/") ? rawUrl : `${baseDir}${rawUrl}`;
              cues.push({
                start: currStart,
                end: currEnd,
                url: resolvedUrl,
                x: parseInt(cMatch[2], 10),
                y: parseInt(cMatch[3], 10),
                w: parseInt(cMatch[4], 10),
                h: parseInt(cMatch[5], 10),
              });
            }
          }
        }
        setThumbnails(cues);
      })
      .catch(() => {});
  }, [thumbnailsVttUrl]);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!barRef.current || duration <= 0) return;
    const rect = barRef.current.getBoundingClientRect();
    const mouseX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    let ratio = mouseX / rect.width;
    let targetTime = ratio * duration;

    // Magnetic 12px Scene Cut Snapping
    const snapPxThreshold = 12;
    for (const sc of scenes) {
      const cutPx = (sc.timestamp / duration) * rect.width;
      if (Math.abs(mouseX - cutPx) <= snapPxThreshold) {
        targetTime = sc.timestamp;
        ratio = cutPx / rect.width;
        break;
      }
    }

    setHoverX(ratio * rect.width);
    setHoverTime(targetTime);
    setIsHovering(true);
  };

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (hoverTime !== null) {
      onSeek(hoverTime);
    }
  };

  const formatTime = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? "0" : ""}${s}`;
  };

  const progressPct = duration > 0 ? (currentTime / duration) * 100 : 0;
  const bufferPct = duration > 0 ? (bufferedEnd / duration) * 100 : 0;

  // Active thumbnail cue for hover position
  const activeThumbnail = hoverTime !== null ? thumbnails.find((t) => hoverTime >= t.start && hoverTime <= t.end) : null;

  return (
    <div className={`relative select-none py-4 ${className}`}>
      {/* Hover Thumbnail Card */}
      {isHovering && hoverTime !== null && (
        <div
          className="pointer-events-none absolute bottom-12 -translate-x-1/2 rounded-xl overflow-hidden border border-white/20 bg-black/80 backdrop-blur-md shadow-2xl p-1.5 transition-opacity duration-150"
          style={{ left: `${hoverX}px` }}
        >
          {activeThumbnail ? (
            <div
              className="rounded-lg overflow-hidden border border-white/10"
              style={{
                width: `${activeThumbnail.w}px`,
                height: `${activeThumbnail.h}px`,
                backgroundImage: `url(${activeThumbnail.url})`,
                backgroundPosition: `-${activeThumbnail.x}px -${activeThumbnail.y}px`,
                backgroundRepeat: "no-repeat",
              }}
            />
          ) : (
            <div className="w-36 h-20 flex items-center justify-center text-xs text-white/50 bg-neutral-900 rounded-lg">
              {formatTime(hoverTime)}
            </div>
          )}
          <div className="mt-1 text-center font-mono text-xs font-semibold text-white">
            {formatTime(hoverTime)}
          </div>
        </div>
      )}

      {/* Progress Track */}
      <div
        ref={barRef}
        onClick={handleClick}
        onMouseMove={handleMouseMove}
        onMouseEnter={() => setIsHovering(true)}
        onMouseLeave={() => setIsHovering(false)}
        className="relative h-2 w-full cursor-pointer rounded-full bg-white/15 transition-all hover:h-3"
      >
        {/* Buffer Bar */}
        <div
          className="absolute left-0 top-0 h-full rounded-full bg-white/25 transition-all"
          style={{ width: `${bufferPct}%` }}
        />

        {/* Playback Fill Bar */}
        <div
          className="absolute left-0 top-0 h-full rounded-full bg-white shadow-[0_0_12px_rgba(255,255,255,0.7)]"
          style={{ width: `${progressPct}%` }}
        />

        {/* Scene Cut Markers */}
        {scenes.map((scene, idx) => {
          if (duration <= 0) return null;
          const pos = (scene.timestamp / duration) * 100;
          return (
            <div
              key={idx}
              className="absolute top-0 h-full w-0.5 bg-black/70 rounded-full"
              style={{ left: `${pos}%` }}
              title={scene.label}
            />
          );
        })}

        {/* Thumb Scrubber Handle */}
        <div
          className="absolute top-1/2 h-4 w-4 -translate-y-1/2 -translate-x-1/2 rounded-full bg-white shadow-md transition-transform scale-0 group-hover:scale-100"
          style={{ left: `${progressPct}%` }}
        />
      </div>
    </div>
  );
};
