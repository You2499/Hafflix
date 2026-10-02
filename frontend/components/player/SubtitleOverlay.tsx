"use client";

import { useEffect, useRef, useState } from "react";

interface SubtitleCue {
  startTime: number;
  endTime: number;
  text: string;
}

interface SubtitleOverlayProps {
  video: HTMLVideoElement | null;
  activeUrl: string | null;
  offsetMs: number;
  isOsdVisible: boolean;
}

function parseVttTimestamp(timestamp: string): number {
  const parts = timestamp.trim().split(":");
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
  return 0;
}

function parseWebVtt(vttContent: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  const lines = vttContent.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  let i = 0;

  // Skip WEBVTT header
  while (i < lines.length && !lines[i].includes("-->")) {
    i++;
  }

  while (i < lines.length) {
    const line = lines[i].trim();
    if (line.includes("-->")) {
      const arrowIndex = line.indexOf("-->");
      const startStr = line.substring(0, arrowIndex).trim();
      const rest = line.substring(arrowIndex + 3).trim();
      const endStr = rest.split(/\s+/)[0]; // strip positioning settings like line:10%

      const startTime = parseVttTimestamp(startStr);
      const endTime = parseVttTimestamp(endStr);

      i++;
      const textLines: string[] = [];
      while (i < lines.length && lines[i].trim() !== "") {
        // Strip out HTML tags like <b>, <i>, <c.color>, <v Voice>
        const cleanLine = lines[i].replace(/<[^>]+>/g, "").trim();
        if (cleanLine) {
          textLines.push(cleanLine);
        }
        i++;
      }

      if (textLines.length > 0 && endTime > startTime) {
        cues.push({
          startTime,
          endTime,
          text: textLines.join("\n"),
        });
      }
    } else {
      i++;
    }
  }

  return cues;
}

export function SubtitleOverlay({
  video,
  activeUrl,
  offsetMs,
  isOsdVisible,
}: SubtitleOverlayProps) {
  const [cues, setCues] = useState<SubtitleCue[]>([]);
  const [currentText, setCurrentText] = useState<string | null>(null);
  const rafRef = useRef<number | null>(null);
  const cuesRef = useRef<SubtitleCue[]>([]);
  const offsetRef = useRef<number>(offsetMs);
  // Forward-cue cursor shared by the rAF loop and all seek/track listeners
  // (component level so seeks can reset the exact cell the loop reads).
  const cueCursorRef = useRef(0);

  // Keep refs in sync inside an effect (StrictMode-safe, no render-time writes).
  useEffect(() => {
    offsetRef.current = offsetMs;
    cuesRef.current = cues;
    cueCursorRef.current = 0;
  }, [offsetMs, cues]);

  // Load and parse WebVTT when activeUrl changes
  useEffect(() => {
    if (!activeUrl) {
      setCues([]);
      setCurrentText(null);
      return;
    }

    let isDisposed = false;
    // Abortable: rapid Off→En→other switches used to spawn parallel
    // tunnel fetches where only setState was guarded (last-resolve-wins
    // on bandwidth already paid for).
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    fetch(activeUrl, { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      })
      .then((text) => {
        if (isDisposed) return;
        const parsed = parseWebVtt(text);
        setCues(parsed);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        console.warn("[SubtitleOverlay] Failed to load subtitle track:", err);
        if (!isDisposed) {
          setCues([]);
          setCurrentText(null);
        }
      });

    return () => {
      isDisposed = true;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [activeUrl]);

  // Sync subtitle cues with video playback time
  useEffect(() => {
    if (!video || !activeUrl) {
      setCurrentText(null);
      return;
    }

    // Forward-moving cursor over the time-ordered cue list: playback
    // advances monotonically, so the next match is almost always the
    // cursor or its neighbor — no full scan per animation frame.
    const checkCues = () => {
      const activeCues = cuesRef.current;
      if (activeCues.length === 0) {
        setCurrentText(null);
        return;
      }
      const effectiveTime = video.currentTime + offsetRef.current / 1000.0;
      const count = activeCues.length;
      let cursor = cueCursorRef.current;
      if (cursor < 0 || cursor >= count) cursor = 0;
      const hits = (index: number): boolean =>
        index >= 0 &&
        index < count &&
        effectiveTime >= activeCues[index].startTime &&
        effectiveTime < activeCues[index].endTime;
      let found = -1;
      let probe = -1;
      if (hits(cursor)) found = cursor;
      else if (hits(cursor + 1)) found = cursor + 1;
      else {
        // Binary search on startTime (cues arrive time-ordered), then scan
        // backwards for the FIRST containing cue so overlapping speakers
        // match the old linear-scan behavior instead of vanishing.
        let low = 0;
        let high = count - 1;
        probe = -1;
        while (low <= high) {
          const mid = (low + high) >> 1;
          if (activeCues[mid].startTime <= effectiveTime) {
            probe = mid;
            low = mid + 1;
          } else {
            high = mid - 1;
          }
        }
        for (let i = probe; i >= 0 && activeCues[i].startTime <= effectiveTime; i -= 1) {
          if (effectiveTime < activeCues[i].endTime) {
            found = i;
            break;
          }
        }
      }
      cueCursorRef.current = found >= 0 ? found : probe >= 0 ? probe : cursor;
      const nextText = found >= 0 ? activeCues[found].text : null;
      setCurrentText((prev) => (prev !== nextText ? nextText : prev));
    };

    const loop = () => {
      checkCues();
      if (!video.paused && !video.ended) {
        rafRef.current = requestAnimationFrame(loop);
      }
    };

    const onPlay = () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(loop);
    };

    const onPauseOrEnded = () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      checkCues();
    };

    const onTimeUpdate = () => checkCues();
    const onSeeked = () => checkCues();
    // Programmatic currentTime sets while paused don't always fire
    // timeupdate/seeked on every engine — seeking covers scrub-pause.
    // Do NOT reset the forward cursor to 0 here: every inter-cue gap would
    // force a full re-search next frame (flicker/late cue under load).
    // checkCues() binary-searches from the preserved cursor instead.
    const onSeeking = () => {
      checkCues();
    };

    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPauseOrEnded);
    video.addEventListener("ended", onPauseOrEnded);
    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("seeking", onSeeking);
    video.addEventListener("seeked", onSeeked);

    // Initial check
    checkCues();
    if (!video.paused && !video.ended) {
      rafRef.current = requestAnimationFrame(loop);
    }

    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPauseOrEnded);
      video.removeEventListener("ended", onPauseOrEnded);
      video.removeEventListener("timeupdate", onTimeUpdate);
      video.removeEventListener("seeking", onSeeking);
      video.removeEventListener("seeked", onSeeked);
    };
  }, [video, activeUrl]);

  if (!activeUrl || !currentText) {
    return null;
  }

  return (
    <div
      className={`pointer-events-none absolute inset-x-0 z-30 flex justify-center px-6 sm:px-12 md:px-20 ${
        isOsdVisible ? "bottom-24 sm:bottom-28" : "bottom-8 sm:bottom-12"
      }`}
    >
      <div
        className="max-w-4xl text-center select-none bg-transparent"
        style={{ background: "transparent" }}
      >
        <span
          className="inline-block text-white font-sans font-semibold text-lg sm:text-xl md:text-2xl lg:text-3xl leading-snug whitespace-pre-line tracking-wide"
          style={{
            background: "transparent",
            color: "#ffffff",
            textShadow:
              "0 2px 4px rgba(0,0,0,0.95), 0 0 3px rgba(0,0,0,1), 0 1px 2px #000000, 0 3px 8px rgba(0,0,0,0.8)",
          }}
        >
          {currentText}
        </span>
      </div>
    </div>
  );
}
