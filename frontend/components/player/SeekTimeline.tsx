"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface CueData {
  start: number;
  end: number;
  spriteUrl: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface SeekTimelineProps {
  currentTime: number;
  duration: number;
  buffered: { start: number; end: number }[];
  thumbnailVttUrl?: string | null;
  onSeek: (timeSeconds: number) => void;
  sceneTimes?: number[];
}

function parseVttTime(timeStr: string): number {
  const parts = timeStr.trim().split(":");
  if (parts.length === 3) {
    const hours = parseFloat(parts[0]);
    const minutes = parseFloat(parts[1]);
    const seconds = parseFloat(parts[2]);
    return hours * 3600 + minutes * 60 + seconds;
  }
  if (parts.length === 2) {
    const minutes = parseFloat(parts[0]);
    const seconds = parseFloat(parts[1]);
    return minutes * 60 + seconds;
  }
  return parseFloat(timeStr) || 0;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const s = Math.floor(seconds);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  }
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function SeekTimeline({
  currentTime,
  duration,
  buffered,
  thumbnailVttUrl,
  onSeek,
  sceneTimes = [],
}: SeekTimelineProps) {
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const [cues, setCues] = useState<CueData[]>([]);
  const [isHovering, setIsHovering] = useState(false);
  const [hoverFraction, setHoverFraction] = useState(0);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // rAF-throttled scrub: pointermove only records intent, a single rAF
  // per frame commits the seek so we never storm the media pipeline.
  const pendingSeekRef = useRef<number | null>(null);
  const scrubRafRef = useRef<number | null>(null);
  const isScrubbingRef = useRef(false);
  const onSeekRef = useRef(onSeek);
  onSeekRef.current = onSeek;

  const handlePointerEnter = useCallback(() => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = setTimeout(() => {
      setIsHovering(true);
      hoverTimerRef.current = null;
    }, 80);
  }, []);

  const handlePointerLeave = useCallback(() => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setIsHovering(false);
  }, []);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    };
  }, []);

  // Fetch and parse WebVTT thumbnail atlas cues
  useEffect(() => {
    if (!thumbnailVttUrl) {
      setCues([]);
      return;
    }
    let cancelled = false;
    fetch(thumbnailVttUrl)
      .then((res) => (res.ok ? res.text() : ""))
      .then((text) => {
        if (cancelled || !text) return;
        const parsed: CueData[] = [];
        const lines = text.split(/\r?\n/);
        const baseUrl = thumbnailVttUrl.substring(0, thumbnailVttUrl.lastIndexOf("/") + 1);

        for (let i = 0; i < lines.length; i++) {
          const line = lines[i].trim();
          if (line.includes("-->")) {
            const [startStr, endStr] = line.split("-->");
            const start = parseVttTime(startStr);
            const end = parseVttTime(endStr);
            const payload = (lines[i + 1] || "").trim();
            if (payload && payload.includes("#xywh=")) {
              const [relUrl, hash] = payload.split("#xywh=");
              const coords = hash.split(",").map(Number);
              if (coords.length === 4) {
                const fullUrl = relUrl.startsWith("http") || relUrl.startsWith("/")
                  ? relUrl
                  : `${baseUrl}${relUrl}`;
                parsed.push({
                  start,
                  end,
                  spriteUrl: fullUrl,
                  x: coords[0],
                  y: coords[1],
                  w: coords[2],
                  h: coords[3],
                });
              }
            }
          }
        }
        setCues(parsed);
      })
      .catch(() => {
        if (!cancelled) setCues([]);
      });

    return () => {
      cancelled = true;
    };
  }, [thumbnailVttUrl]);

  const getTimeFromPointer = useCallback(
    (clientX: number): number => {
      const rect = timelineRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return 0;
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      let targetTime = frac * (duration || 0);

      // Magnetic scene snapping (+/- 1.0s)
      for (const sceneTime of sceneTimes) {
        if (Math.abs(targetTime - sceneTime) < 1.0) {
          targetTime = sceneTime;
          break;
        }
      }
      return targetTime;
    },
    [duration, sceneTimes]
  );

  // Flush pending scrub seeks at most once per animation frame.
  useEffect(() => {
    return () => {
      if (scrubRafRef.current) cancelAnimationFrame(scrubRafRef.current);
    };
  }, []);

  const commitPendingSeek = useCallback(() => {
    scrubRafRef.current = null;
    if (pendingSeekRef.current !== null) {
      const target = pendingSeekRef.current;
      pendingSeekRef.current = null;
      onSeekRef.current(target);
    }
  }, []);

  const scheduleSeek = useCallback(
    (timeSeconds: number) => {
      pendingSeekRef.current = timeSeconds;
      if (scrubRafRef.current === null) {
        scrubRafRef.current = requestAnimationFrame(commitPendingSeek);
      }
    },
    [commitPendingSeek],
  );

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = timelineRef.current?.getBoundingClientRect();
    if (!rect) return;
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setHoverFraction(frac);

    if (isScrubbingRef.current) {
      scheduleSeek(getTimeFromPointer(e.clientX));
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setIsHovering(true);
    setIsScrubbing(true);
    isScrubbingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    scheduleSeek(getTimeFromPointer(e.clientX));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    setIsScrubbing(false);
    isScrubbingRef.current = false;
    if (scrubRafRef.current !== null) {
      cancelAnimationFrame(scrubRafRef.current);
      scrubRafRef.current = null;
    }
    // Commit the final position synchronously so the release point lands.
    if (pendingSeekRef.current !== null) {
      const target = pendingSeekRef.current;
      pendingSeekRef.current = null;
      onSeekRef.current(target);
    }
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignored
    }
  };

  const hoverTime = hoverFraction * (duration || 0);
  // No fallback to cues[0]: outside all cue ranges there is genuinely no
  // preview — showing the first sprite would be confidently wrong.
  const activeCue = cues.find((c) => hoverTime >= c.start && hoverTime < c.end) ?? null;

  const currentPercent = duration > 0 ? (currentTime / duration) * 100 : 0;
  const hoverPercent = hoverFraction * 100;

  const [viewportWidth, setViewportWidth] = useState(1280);

  useEffect(() => {
    const updateSize = () => setViewportWidth(window.innerWidth);
    updateSize();
    window.addEventListener("resize", updateSize);
    return () => window.removeEventListener("resize", updateSize);
  }, []);

  // Responsive preview dimensions (16:9)
  const cardWidth = viewportWidth < 480 ? 200 : viewportWidth < 768 ? 280 : 384;
  const cardHeight = Math.round((cardWidth * 9) / 16);

  return (
    <div
      ref={timelineRef}
      className={`relative flex h-8 w-full select-none items-center py-2 group ${
        isScrubbing ? "cursor-grabbing" : "cursor-pointer"
      }`}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onPointerMove={handlePointerMove}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
    >
      {/* Floating 384x216 Preview Card */}
      {isHovering && duration > 0 && activeCue && (
        <div
          className="pointer-events-none absolute bottom-10 z-50 flex flex-col items-center -translate-x-1/2"
          style={{
            left: `calc(clamp(${cardWidth / 2}px, ${hoverPercent}%, calc(100% - ${cardWidth / 2}px)))`,
          }}
        >
          <div
            className="overflow-hidden rounded-[16px] border border-[#333333] bg-[#141414] shadow-2xl shadow-black/80"
            style={{
              width: `${cardWidth}px`,
              height: `${cardHeight}px`,
            }}
          >
            <div
              className="h-full w-full"
              style={{
                backgroundImage: `url(${activeCue.spriteUrl})`,
                backgroundPosition: `-${(activeCue.x / activeCue.w) * cardWidth}px -${(activeCue.y / activeCue.h) * cardHeight}px`,
                backgroundSize: `${cardWidth * 5}px auto`,
                imageRendering: "auto",
              }}
            />
          </div>
          <span className="tnum mt-1.5 rounded-full border border-[#333333] bg-[#141414] px-3 py-0.5 font-sans text-[11px] font-medium text-white shadow-md">
            {formatTime(hoverTime)}
          </span>
        </div>
      )}

      {/* Scrub Bar Track */}
      <div className="relative h-1 group-hover:h-2 w-full rounded-full bg-white/20 transition-all duration-150">
        {/* Buffered Ranges */}
        {duration > 0 &&
          buffered.map((range, i) => {
            const left = (range.start / duration) * 100;
            const width = ((range.end - range.start) / duration) * 100;
            return (
              <div
                key={i}
                className="absolute top-0 h-full rounded-full bg-white/35"
                style={{
                  left: `${left}%`,
                  width: `${width}%`,
                }}
              />
            );
          })}

        {/* Hover Highlight */}
        {isHovering && (
          <div
            className="absolute top-0 h-full rounded-full bg-white/25"
            style={{ width: `${hoverPercent}%` }}
          />
        )}

        {/* Playhead Progress */}
        <div
          className="absolute top-0 h-full rounded-full bg-[#E60023]"
          style={{ width: `${currentPercent}%` }}
        />

        {/* Playhead Thumb */}
        <div
          className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-lg ring-2 ring-[#E60023]/40 transition-transform duration-150 ease-out scale-0 group-hover:scale-100"
          style={{ left: `${currentPercent}%` }}
        />
      </div>
    </div>
  );
}
