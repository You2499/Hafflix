"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { getPlaybackHandle } from "@/core/playback/playbackHandle";
import { estimateResourceBandwidthBps, getLastSegmentBitrate } from "@/core/playback/playlist";

interface StatsForNerdsProps {
  video: HTMLVideoElement | null;
  modeLabel: string;
  isOpen: boolean;
  onClose: () => void;
}

function bps(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v) || v <= 0) return "—";
  return `${Math.round(v).toLocaleString("en-US")} bps`;
}

function Row({ k, v, warn }: { k: string; v: string; warn?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-[2px] font-mono text-[11px] tabular-nums">
      <span className="shrink-0 text-white/40">{k}</span>
      <span className={`break-all text-right ${warn ? "text-amber-300" : "text-white/90"}`}>{v}</span>
    </div>
  );
}

function Section({ t, children }: { t: string; children: React.ReactNode }) {
  return (
    <div className="mb-2.5 last:mb-0">
      <div className="mb-0.5 border-b border-white/10 pb-0.5 text-[10px] font-semibold uppercase tracking-[0.15em] text-white/35">
        {t}
      </div>
      {children}
    </div>
  );
}

export function StatsForNerds({ video, modeLabel, isOpen, onClose }: StatsForNerdsProps) {
  const [, setTick] = useState(0);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const update = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!isOpen) {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
      return;
    }
    update();
    intervalRef.current = setInterval(update, 500);
    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, [isOpen, update]);

  if (!isOpen || !video) return null;

  const handle = getPlaybackHandle(video);
  const snap = handle?.getSnapshot() ?? null;

  const width = snap?.width || video.videoWidth || 0;
  const height = snap?.height || video.videoHeight || 0;
  const bitrate = snap?.fragmentBitrate || snap?.currentBitrate || null;
  // Raw number only: newest finished segment's measured cost, identical on
  // every engine. No EWMA smoothing anywhere in this panel.
  const measured = getLastSegmentBitrate() ?? estimateResourceBandwidthBps();
  const levels = snap?.levels ?? [];
  const activeIdx = snap && snap.currentLevel >= 0
    ? snap.currentLevel
    : snap && snap.loadLevel >= 0
      ? snap.loadLevel
      : -1;
  const nextIdx = snap && snap.autoEnabled && snap.nextAutoLevel >= 0 ? snap.nextAutoLevel : -1;

  const range = (snap?.videoRange ?? "").toUpperCase();
  const supp = snap?.supplementalCodecs ?? "";
  const isDV = supp.startsWith("dvh1") || supp.startsWith("dvhe");
  const hdr = isDV ? `DV ${supp.split(".")[1] ?? ""}`.trim() : range === "PQ" ? "HDR10" : range === "HLG" ? "HLG" : "SDR";

  let fwd = 0;
  let back = 0;
  let bufferedTotal = 0;
  for (let i = 0; i < video.buffered.length; i += 1) {
    const s = video.buffered.start(i);
    const e = video.buffered.end(i);
    bufferedTotal += e - s;
    if (s <= video.currentTime && e >= video.currentTime) {
      fwd = e - video.currentTime;
      back = video.currentTime - s;
    }
  }
  const bufBytes = ((bufferedTotal * (bitrate || 0)) / 8);
  const bufSize = bufBytes <= 0 ? "0 B" : `${Math.round(bufBytes).toLocaleString("en-US")} B`;

  let decoded = "—";
  let dropped = "—";
  let dropPct = "—";
  let dropWarn = false;
  if (typeof video.getVideoPlaybackQuality === "function") {
    try {
      const q = video.getVideoPlaybackQuality();
      decoded = q.totalVideoFrames.toLocaleString();
      dropped = q.droppedVideoFrames.toLocaleString();
      dropPct = q.totalVideoFrames > 0 ? `${((q.droppedVideoFrames / q.totalVideoFrames) * 100).toFixed(3)}%` : "0.000%";
      dropWarn = q.droppedVideoFrames > 0;
    } catch {
      // unavailable
    }
  }

  const fmtTc = (s: number): string => {
    if (!Number.isFinite(s) || s < 0) return "—";
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = (s % 60).toFixed(1).padStart(4, "0");
    return `${h}:${String(m).padStart(2, "0")}:${sec}`;
  };

  return (
    <div className="pointer-events-auto absolute right-5 top-20 z-[60] max-h-[calc(100vh-7rem)] w-[300px] overflow-y-auto rounded-lg border border-white/10 bg-black/85 px-3 py-2.5 backdrop-blur-xl">
      <div className="mb-1.5 flex items-center justify-between border-b border-white/10 pb-1.5">
        <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.2em] text-white/60">Stats</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close stats"
          className="rounded px-1.5 py-0.5 text-sm leading-none text-white/40 hover:bg-white/10 hover:text-white"
        >
          ×
        </button>
      </div>

      <Section t="Video">
        <Row k="Resolution" v={width > 0 && height > 0 ? `${width}×${height}` : "—"} />
        <Row k="Frame Rate" v={snap?.frameRate && snap.frameRate > 0 ? `${snap.frameRate.toFixed(3)} fps` : "—"} />
        <Row k="HDR" v={snap ? hdr : "—"} />
      </Section>

      <Section t="Codecs">
        <Row k="Video" v={snap?.videoCodec || "—"} />
        <Row k="Audio" v={snap?.audioCodec || "—"} />
        {snap?.audioTrack ? <Row k="Track" v={snap.audioTrack} /> : null}
      </Section>

      <Section t="Adaptive Bitrate">
        <Row k="Bitrate" v={bps(bitrate)} />
        <Row k="Throughput" v={bps(measured)} />
        <Row k="Mode" v={snap ? (snap.autoEnabled ? "auto" : "locked") : "—"} />
        <Row
          k="Rung"
          v={levels.length > 0 && activeIdx >= 0 ? `${activeIdx + 1} of ${levels.length} (${levels[activeIdx]?.height ?? "?"}p)` : levels.length > 0 ? `auto · ${levels.length} rungs` : "—"}
        />
        {nextIdx >= 0 && levels[nextIdx] ? (
          <Row k="Next" v={`${levels[nextIdx]?.height ?? "?"}p · ${bps(levels[nextIdx]?.bitrate ?? null)}`} />
        ) : null}
      </Section>

      <Section t="Buffer">
        <Row k="Forward" v={`${fwd.toFixed(2)}s`} warn={fwd < 4} />
        <Row k="Back" v={`${back.toFixed(2)}s`} />
        <Row k="Size" v={bufSize} />
      </Section>

      <Section t="Frames">
        <Row k="Decoded" v={decoded} />
        <Row k="Dropped" v={dropped} warn={dropWarn} />
        <Row k="Drop Rate" v={dropPct} warn={dropWarn} />
      </Section>

      <Section t="Engine">
        <Row k="Engine" v={snap?.engineLabel || modeLabel} />
        <Row k="Playhead" v={fmtTc(video.currentTime)} />
        <Row k="Duration" v={fmtTc(video.duration)} />
      </Section>
    </div>
  );
}
