"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { MutableRefObject } from "react";

interface CueData {
  start: number;
  end: number;
  spriteUrl: string;
  x: number;
  y: number;
  w: number;
  h: number;
  sheetCols: number;
  sheetRows: number;
}

export interface TimelineMarker {
  time: number;
  color: string;
  label: string;
}

interface SeekTimelineProps {
  currentTime: number;
  duration: number;
  buffered: { start: number; end: number }[];
  thumbnailVttUrl?: string | null;
  video?: HTMLVideoElement | null;
  onSeek: (timeSeconds: number) => void;
  sceneTimes?: number[];
  /** Exact jumps (marker clicks): bypasses scrub debounce/snap. */
  onSeekExact?: (timeSeconds: number) => void;
  /** Visible ticks on the track (click seeks). Snaps magnetically like scenes. */
  markers?: TimelineMarker[];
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

/**
 * Cue lookup without the O(N) scan: cues arrive time-ordered from the VTT
 * parser, so check the last-hit hint + neighbors first (scrubbing moves
 * continuously), then binary-search by start. Keeps 60–120 pointermove/s
 * from each paying a full 933-cue scan on Mayday-class titles.
 */
function findCue(cues: CueData[], timeSeconds: number, hintRef: MutableRefObject<number>): CueData | null {
  const count = cues.length;
  if (count === 0) return null;
  let hint = hintRef.current;
  if (hint < 0 || hint >= count) hint = 0;
  for (let distance = 0; distance <= 2; distance += 1) {
    for (const index of [hint + distance, hint - distance]) {
      if (index < 0 || index >= count) continue;
      const candidate = cues[index];
      if (timeSeconds >= candidate.start && timeSeconds < candidate.end) {
        hintRef.current = index;
        return candidate;
      }
    }
  }
  let low = 0;
  let high = count - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const candidate = cues[mid];
    if (timeSeconds < candidate.start) high = mid - 1;
    else if (timeSeconds >= candidate.end) low = mid + 1;
    else {
      hintRef.current = mid;
      return candidate;
    }
  }
  return null;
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
  video,
  onSeek,
  sceneTimes = [],
  onSeekExact,
  markers = [],
}: SeekTimelineProps) {
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const [cues, setCues] = useState<CueData[]>([]);
  const [aspectRatio, setAspectRatio] = useState<number>(16 / 9);

  useEffect(() => {
    if (!video) return;
    const updateRatio = () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        const ratio = video.videoWidth / video.videoHeight;
        if (Number.isFinite(ratio) && ratio > 0.4 && ratio < 3.5) {
          setAspectRatio(ratio);
        }
      }
    };
    updateRatio();
    video.addEventListener("loadedmetadata", updateRatio);
    video.addEventListener("resize", updateRatio);
    return () => {
      video.removeEventListener("loadedmetadata", updateRatio);
      video.removeEventListener("resize", updateRatio);
    };
  }, [video]);
  const [isHovering, setIsHovering] = useState(false);
  const [hoverFraction, setHoverFraction] = useState(0);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const isScrubbingRef = useRef(false);
  const onSeekRef = useRef(onSeek);
  onSeekRef.current = onSeek;
  // Pointermove coalescing: raw events arrive at 60–120/s and each one used
  // to force a sync layout read + 1–2 setStates + full re-render. Now the
  // handler only records the latest x and schedules one rAF flush per
  // frame; the rect is measured once per flush, and state only changes
  // when the value actually moved.
  const hoverRafRef = useRef<number | null>(null);
  const pendingClientXRef = useRef<number | null>(null);
  const cueHintRef = useRef(0);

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
      if (hoverRafRef.current !== null) cancelAnimationFrame(hoverRafRef.current);
    };
  }, []);

  // Fetch and parse WebVTT thumbnail atlas cues (8s timeout — a hung
  // tunnel fetch must never wedge the seeker setup forever).
  useEffect(() => {
    if (!thumbnailVttUrl) {
      setCues([]);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    fetch(thumbnailVttUrl, { signal: controller.signal })
      .then((res) => (res.ok ? res.text() : ""))
      .then((text) => {
        if (cancelled || !text) return;
        const rawCues: {
          start: number;
          end: number;
          spriteUrl: string;
          x: number;
          y: number;
          w: number;
          h: number;
        }[] = [];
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
                rawCues.push({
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

        // Determine column and row counts for each sprite sheet
        const sheetBounds = new Map<string, { maxCol: number; maxRow: number }>();
        for (const cue of rawCues) {
          const col = Math.floor(cue.x / (cue.w || 480));
          const row = Math.floor(cue.y / (cue.h || 270));
          const bounds = sheetBounds.get(cue.spriteUrl);
          if (!bounds) {
            sheetBounds.set(cue.spriteUrl, { maxCol: col, maxRow: row });
          } else {
            bounds.maxCol = Math.max(bounds.maxCol, col);
            bounds.maxRow = Math.max(bounds.maxRow, row);
          }
        }

        const parsed: CueData[] = rawCues.map((cue) => {
          const bounds = sheetBounds.get(cue.spriteUrl);
          return {
            ...cue,
            sheetCols: Math.max(5, (bounds?.maxCol ?? 0) + 1),
            sheetRows: Math.max(1, (bounds?.maxRow ?? 0) + 1),
          };
        });

        // Time-ordered input is a hard precondition for the hinted +
        // binary cue lookup below (old linear .find tolerated anything).
        parsed.sort((a, b) => a.start - b.start);
        setCues(parsed);
      })
      .catch(() => {
        if (!cancelled) setCues([]);
      });

    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
      controller.abort();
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

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    pendingClientXRef.current = e.clientX;
    if (hoverRafRef.current !== null) return;
    hoverRafRef.current = requestAnimationFrame(() => {
      hoverRafRef.current = null;
      const clientX = pendingClientXRef.current;
      pendingClientXRef.current = null;
      if (clientX === null) return;
      const rect = timelineRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      setHoverFraction((prev) => (Math.abs(prev - frac) < 0.0005 ? prev : frac));

      if (isScrubbingRef.current) {
        let targetTime = frac * (duration || 0);
        // Magnetic scene snapping (+/- 1.0s)
        for (const sceneTime of sceneTimes) {
          if (Math.abs(targetTime - sceneTime) < 1.0) {
            targetTime = sceneTime;
            break;
          }
        }
        setScrubTime((prev) =>
          prev !== null && Math.abs(prev - targetTime) < 0.01 ? prev : targetTime,
        );
      }
    });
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
    
    setScrubTime(getTimeFromPointer(e.clientX));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    setIsScrubbing(false);
    isScrubbingRef.current = false;

    // Flush any pointermove still queued in rAF first: pointerup can land
    // before the coalesced flush fires, which would commit one frame stale
    // (or null → no seek at all on flick-scrubs).
    if (hoverRafRef.current !== null) {
      cancelAnimationFrame(hoverRafRef.current);
      hoverRafRef.current = null;
    }
    const pendingX = pendingClientXRef.current;
    pendingClientXRef.current = null;
    let commitTime = scrubTime;
    if (pendingX !== null) {
      const rect = timelineRef.current?.getBoundingClientRect();
      if (rect && rect.width > 0) {
        const frac = Math.max(0, Math.min(1, (pendingX - rect.left) / rect.width));
        setHoverFraction(frac);
        commitTime = frac * (duration || 0);
        setScrubTime(commitTime);
      }
    }
    // Commit the final position synchronously on release
    if (commitTime !== null) {
      onSeekRef.current(commitTime);
      setScrubTime(null);
    }

    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignored
    }
  };

  const hoverTime = hoverFraction * (duration || 0);
  const activeCue = findCue(cues, hoverTime, cueHintRef);

  // Warm the neighboring atlas sheet while hovering: crossing into a new
  // 13MP sheet over the tunnel faults a full fetch+decode mid-scrub, so
  // prefetch ONE neighbor off the interaction path. Sheet order memoized
  // per cue list (the old O(N^2) rebuild ran per cue crossing); keyed on
  // the sprite URL string so re-renders don't refire.
  const prevSpriteRef = useRef<string | null>(null);
  const sheetOrderRef = useRef<string[]>([]);
  const sheetCuesRef = useRef<CueData[]>([]);
  const activeSpriteUrl = activeCue?.spriteUrl ?? null;
  useEffect(() => {
    if (sheetCuesRef.current !== cues) {
      const order: string[] = [];
      for (const cue of cues) {
        if (!order.includes(cue.spriteUrl)) order.push(cue.spriteUrl);
      }
      sheetOrderRef.current = order;
      sheetCuesRef.current = cues;
    }
    if (!activeSpriteUrl || activeSpriteUrl === prevSpriteRef.current) return;
    prevSpriteRef.current = activeSpriteUrl;
    try {
      const order = sheetOrderRef.current;
      const at = order.indexOf(activeSpriteUrl);
      // Current sheet (cheap if cached) + exactly one neighbor ahead.
      const warm = (url: string | undefined) => {
        if (!url) return;
        const img = new Image();
        img.decoding = "async";
        img.src = url;
      };
      warm(activeSpriteUrl);
      warm(order[at + 1]);
    } catch {
      // Prefetch is best-effort only.
    }
  }, [activeSpriteUrl, cues]);

  const effectiveTime = scrubTime !== null ? scrubTime : currentTime;
  const currentPercent = duration > 0 ? (effectiveTime / duration) * 100 : 0;
  const hoverPercent = hoverFraction * 100;

  const [viewportWidth, setViewportWidth] = useState(1280);

  useEffect(() => {
    const updateSize = () => setViewportWidth(window.innerWidth);
    updateSize();
    window.addEventListener("resize", updateSize);
    return () => window.removeEventListener("resize", updateSize);
  }, []);

  // Responsive preview dimensions scaled by video aspect ratio
  const cardWidth = viewportWidth < 480 ? 200 : viewportWidth < 768 ? 280 : 384;
  const cardHeight = Math.max(80, Math.round(cardWidth / (aspectRatio || (16 / 9))));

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
      onPointerCancel={() => {
        // Gesture aborted by the system: drop the scrub, seek nothing.
        setIsScrubbing(false);
        isScrubbingRef.current = false;
        setScrubTime(null);
        setIsHovering(false);
      }}
    >
      {/* Floating Preview Card & Time Pill */}
      {isHovering && duration > 0 && (
        <div
          className="pointer-events-none absolute bottom-10 z-50 flex flex-col items-center -translate-x-1/2"
          style={{
            left: `calc(clamp(${activeCue ? cardWidth / 2 : 44}px, ${hoverPercent}%, calc(100% - ${activeCue ? cardWidth / 2 : 44}px)))`,
          }}
        >
          {activeCue && (
            <div
              className="overflow-hidden rounded-[16px] border border-[#333333] bg-[#141414] shadow-2xl"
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
                  backgroundSize: `${cardWidth * activeCue.sheetCols}px ${cardHeight * activeCue.sheetRows}px`,
                  imageRendering: "auto",
                }}
              />
            </div>
          )}
          <span className="tnum mt-2 rounded-[8px] border border-[#333333] bg-[#141414]/95 px-3.5 py-1 sm:px-4 sm:py-1.5 font-sans text-xs sm:text-[13px] font-semibold text-white shadow-xl backdrop-blur-md">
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

        {/* Marker ticks — click seeks straight to them */}
        {duration > 0 &&
          markers.map((marker, i) => {
            if (!Number.isFinite(marker.time) || marker.time < 0 || marker.time > duration) {
              return null;
            }
            return (
              <button
                key={`${marker.label}-${i}`}
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  const exact = Math.max(0, Math.min(marker.time, duration));
                  if (onSeekExact) onSeekExact(exact);
                  else onSeekRef.current(exact);
                }}
                aria-label={`Seek to ${marker.label}`}
                className="absolute top-1/2 z-10 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-black/60 transition-transform hover:scale-125"
                style={{ left: `${(marker.time / duration) * 100}%`, backgroundColor: marker.color }}
              />
            );
          })}

        {/* Playhead Thumb */}
        <div
          className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-lg ring-2 ring-[#E60023]/40 transition-transform duration-150 ease-out scale-0 group-hover:scale-100"
          style={{ left: `${currentPercent}%` }}
        />
      </div>
    </div>
  );
}
