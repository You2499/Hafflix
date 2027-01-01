"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { Check, Copy, LoaderCircle, X } from "lucide-react";
import { getCapabilityReport, getPlaybackHandle } from "@/core/playback/playbackHandle";
import { estimateResourceBandwidthBps, getLastSegmentBitrate } from "@/core/playback/playlist";
import { getRecentBandwidth } from "@/lib/network-probe";
import { familyCodecHdr, formatDataPerHour, formatRenditionLabel } from "@/lib/formatters";
import { FAMILY_PREFERENCE } from "@/core/playback/MediaFamilySelector";
import type { QualityLevel } from "./QualityMenu";

interface StatsForNerdsProps {
  video: HTMLVideoElement | null;
  modeLabel: string;
  qualityStatus?: "met" | "review" | null;
  isOpen: boolean;
  onClose: () => void;
}

function bps(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v) || v <= 0) return "—";
  return `${Math.round(v).toLocaleString("en-US")} bps`;
}

function Row({ k, v, warn }: { k: string; v: string; warn?: boolean }) {
  return (
    <div className="terminal flex items-baseline justify-between gap-2 py-[1px] text-[11px] leading-[1.35]">
      <span className="shrink-0 text-white/40">{k}</span>
      <span className={`break-all text-right ${warn ? "text-[#F59E0B]" : "text-white/90"}`}>{v}</span>
    </div>
  );
}

// Shared with the admin live-troubleshoot view so a pulled snapshot renders
// word-for-word like the on-device panel.
export { Row as StatsTableRow };

function Section({ t, children }: { t: string; children: React.ReactNode }) {
  return (
    <div className="mb-2 last:mb-0">
      <div className="mb-0.5 border-b border-[#222222] pb-0.5 font-sans text-[10px] font-semibold uppercase tracking-[0.08em] text-white/40">
        {t}
      </div>
      {children}
    </div>
  );
}

export { Section as StatsTableSection };

export function StatsForNerds({ video, modeLabel, qualityStatus, isOpen, onClose }: StatsForNerdsProps) {
  const [, setTick] = useState(0);
  const [copied, setCopied] = useState(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const update = useCallback(() => {
    // Never churn hidden tabs / closed panel: the interval keeps running
    // but skips work when the document is hidden.
    try {
      if (typeof document !== "undefined" && document.hidden) return;
    } catch {
      // ignore
    }
    setTick((t) => t + 1);
  }, []);

  useEffect(() => {
    if (!isOpen || !video) {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
      return;
    }
    update();
    // Base 500ms tick is cheap (tiny memo-ized tree, no layout reads
    // beyond buffered ranges). Event-driven immediate refreshes below
    // make ABR snap on every fragment/switch without a faster interval.
    intervalRef.current = setInterval(update, 500);
    // Snap on data/level events: FRAG_BUFFERED (hls.js) surfaces as
    // progress/resize/level-switched; native switches surface as resize.
    // This is what makes the panel feel per-frag live instead of 500ms-late.
    const snapNow = () => update();
    video.addEventListener("progress", snapNow);
    video.addEventListener("hls-level-switched", snapNow);
    video.addEventListener("hls-levels", snapNow);
    video.addEventListener("resize", snapNow);
    video.addEventListener("seeked", snapNow);
    video.addEventListener("playing", snapNow);
    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
      video.removeEventListener("progress", snapNow);
      video.removeEventListener("hls-level-switched", snapNow);
      video.removeEventListener("hls-levels", snapNow);
      video.removeEventListener("resize", snapNow);
      video.removeEventListener("seeked", snapNow);
      video.removeEventListener("playing", snapNow);
    };
  }, [isOpen, video, update]);

  if (!isOpen || !video) return null;

  const sampleStatus = qualityStatus === "met" ? "Sample targets met"
    : qualityStatus === "review" ? "Below target in a sample" : "No sample report";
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
  const nextIdx =
    snap && snap.autoEnabled && typeof snap.nextLoadLevel === "number" && snap.nextLoadLevel >= 0
      ? snap.nextLoadLevel
      : snap && snap.autoEnabled && snap.nextAutoLevel >= 0
        ? snap.nextAutoLevel
        : -1;

  // Tier labels (never raw heights): codec context from the attached family.
  const { codec: famCodec } = familyCodecHdr(snap?.family ?? null);
  const rungLabel = (level: QualityLevel | undefined): string => {
    if (!level) return "?";
    const label = formatRenditionLabel(level.width ?? null, level.height, famCodec);
    return `${label.tierShort} (${level.width ?? "?"}×${level.height})`;
  };
  const rungCost = (level: QualityLevel | undefined): string =>
    formatDataPerHour(level?.averageBitrate ?? level?.bitrate ?? null);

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

  const recentBw = getRecentBandwidth();
  const segDur = snap?.segmentDuration || 6;

  // Proof rows for the "why not 4K" verdict: our own ceiling plus the panel
  // AVPlayer actually renders into. If Peak cap reads unlimited while the rung
  // holds below top, the hold is Apple's display-size / internal-estimate
  // decision — never a cap we control.
  let peakCap: number | null | undefined;
  try {
    peakCap = (video as unknown as { webkitPreferredPeakBitRate?: number })
      .webkitPreferredPeakBitRate ?? null;
  } catch {
    peakCap = null;
  }
  const peakCapLabel =
    typeof peakCap === "undefined" || peakCap == null
      ? "n/a (no API)"
      : peakCap === 0
        ? "unlimited"
        : bps(peakCap);
  let displayLabel = "—";
  let elementLabel = "—";
  try {
    if (typeof window !== "undefined" && window.screen) {
      const dpr = window.devicePixelRatio || 1;
      displayLabel = `${window.screen.width}×${window.screen.height} css · DPR ${dpr}`;
    }
    const cw = (video as HTMLVideoElement).clientWidth || 0;
    const ch = (video as HTMLVideoElement).clientHeight || 0;
    if (cw > 0 && ch > 0) {
      const dpr = (typeof window !== "undefined" && window.devicePixelRatio) || 1;
      elementLabel = `${cw}×${ch} css (${Math.round(cw * dpr)}×${Math.round(ch * dpr)} px)`;
    }
  } catch {
    // labels stay em-dash
  }
  const reportForCopy = getCapabilityReport(video);
  const startIdxForCopy = reportForCopy?.startIndex ?? null;

  const copyDiagnostics = () => {
    const report = getCapabilityReport(video);
    const cap = report?.capability ?? null;
    const curRecentBw = getRecentBandwidth();
    const curSegDur = snap?.segmentDuration || 6;
    const segCount = (fwd / curSegDur).toFixed(1);

    const lines = [
      "=== Hafflix Playback Diagnostics ===",
      `Timestamp: ${new Date().toISOString()}`,
      `Playhead: ${fmtTc(video.currentTime)} / ${fmtTc(video.duration)} (State: ${video.paused ? "paused" : video.seeking ? "seeking" : "playing"})`,
      "",
      "--- Video & Codecs ---",
      `Resolution: ${width > 0 && height > 0 ? `${width}×${height}` : "—"}`,
      `Frame Rate: ${snap?.frameRate ? `${snap.frameRate.toFixed(3)} fps` : "—"}`,
      `HDR / Color: ${snap ? hdr : "—"}`,
      `Display (screen): ${displayLabel}`,
      `Video Element: ${elementLabel}`,
      `Video Codec: ${snap?.videoCodec || "—"}`,
      `Audio: ${snap?.audioTrack || snap?.audioCodec || "—"}`,
      "",
      `Encode QC: ${sampleStatus}`,
      "--- Adaptive Bitrate (ABR) ---",
      `Current Bitrate: ${bps(bitrate)}`,
      `Throughput (Goodput): ${bps(measured)}`,
      `ABR EWMA Estimate: ${bps(snap?.bandwidthEstimate)}`,
      `Session / Probed BW: ${bps(curRecentBw)}`,
      `Mode: ${snap ? (snap.autoEnabled ? "auto" : "locked") : "—"}`,
      `Active Rung: ${levels.length > 0 && activeIdx >= 0 ? `${activeIdx + 1} of ${levels.length} · ${rungLabel(levels[activeIdx])}` : "—"}`,
      `Data Rate: ${activeIdx >= 0 ? rungCost(levels[activeIdx]) : "—"}`,
      `Next Rung: ${nextIdx >= 0 && levels[nextIdx] ? `${rungLabel(levels[nextIdx])} · ${bps(levels[nextIdx]?.bitrate ?? null)}` : "—"}`,
      `Throughput Jitter: ${snap?.throughputJitter != null ? `${(snap.throughputJitter * 100).toFixed(1)}% (${snap.throughputJitter < 0.12 ? "stable" : snap.throughputJitter <= 0.25 ? "normal" : "volatile"})` : "—"}`,
      `Dynamic Headroom: ${snap?.dynamicHeadroom != null ? `${snap.dynamicHeadroom.toFixed(2)}x` : "—"}`,
      `Auto Level Capping: ${snap?.autoLevelCapping != null && snap.autoLevelCapping >= 0 ? `${snap.autoLevelCapping + 1} of ${levels.length}` : "uncapped"}`,
      `Max Auto Level: ${snap?.maxAutoLevel != null ? `${snap.maxAutoLevel + 1} of ${levels.length}` : "—"}`,
      `Peak Cap (webkitPreferredPeakBitRate): ${peakCapLabel}`,
      `Fragment Age: ${snap?.lastFragAgeMs != null ? `${(snap.lastFragAgeMs / 1000).toFixed(1)}s` : "—"}`,
      `FPS Drops Noted: ${snap?.fpsDropNoted ? "yes (upgrades paused)" : "no"}`,
      "",
      "--- Buffer ---",
      `Forward Buffer: ${fwd.toFixed(2)}s (${segCount} segments)`,
      `Back Buffer: ${back.toFixed(2)}s`,
      `Segment Grid Duration: ${curSegDur.toFixed(1)}s`,
      `Buffer Size: ${bufSize}`,
      "",
      "--- Decoder Health ---",
      `Decoded Frames: ${decoded}`,
      `Dropped Frames: ${dropped} (${dropPct})`,
      `FPS Drops Noted: ${snap?.fpsDropNoted ? "yes (upgrades paused)" : "no"}`,
      "",
      "--- Engine & Media Family ---",
      `Engine: ${snap?.engineLabel || modeLabel}`,
      `Family: ${report?.family || "none"}`,
      `Demoted Families: ${report?.demoted?.length ? report.demoted.join(", ") : "none"}`,
      `Offered Families: ${report?.available?.length ? report.available.join(", ") : "—"}`,
      `Recommended Rung: ${startIdxForCopy != null && startIdxForCopy >= 0 && levels[startIdxForCopy] ? `${startIdxForCopy + 1} of ${levels.length} · ${rungLabel(levels[startIdxForCopy])}` : "—"}`,
      `Capabilities: H264=${cap?.h264 ? "yes" : "no"}, HEVC=${cap?.hevc ? "yes" : "no"}, AV1=${cap?.av1 ? "yes" : "no"}, HDR=${cap?.hdr ? "yes" : "no"}, DV=${cap?.dolbyVisionP5 || cap?.dolbyVisionP8 ? "yes" : "no"}`,
      `Transport: native=${cap?.nativeHls ? "yes" : "no"} / mse=${cap?.mse ? "yes" : "no"}, qualified=${cap?.qualified === false ? "no (SDR-safe)" : "yes"}, firefoxCapped=${cap?.firefoxCapped ? "yes" : "no"}`,
      "=====================================",
    ];

    const text = lines.join("\n");
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(text).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }).catch(() => {
        try {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          document.body.removeChild(ta);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          // ignore
        }
      });
    }
  };

  return (
    <div
      className="pointer-events-auto absolute inset-0 z-[60] flex items-center justify-center bg-black/60 p-3 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Stats for nerds"
    >
      <div
        className="terminal relative flex max-h-full w-[min(1060px,96%)] flex-col overflow-hidden rounded-[14px] border border-[#2C2C2C] bg-[#141414] shadow-[0_20px_50px_rgba(0,0,0,0.95)]"
        onClick={(e) => e.stopPropagation()}
      >
      {/* Floating controls — no title bar (Watchlist language): content starts immediately. */}
      <div className="absolute right-3 top-3 z-10 flex items-center gap-1.5">
        <button
          type="button"
          onClick={copyDiagnostics}
          aria-label="Copy diagnostics to clipboard"
          title="Copy diagnostics to clipboard"
          className="sr-focusable flex h-7 items-center gap-1 rounded-[6px] border border-[#2C2C2C] bg-[#1A1A1A]/90 px-2.5 text-[10px] text-white/70 transition-colors duration-150 ease-out hover:border-[#383838] hover:bg-[#222222] hover:text-white"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-[#33D17A]" aria-hidden="true" />
              <span className="text-[#33D17A]">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" aria-hidden="true" />
              <span>Copy</span>
            </>
          )}
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close stats"
          className="sr-focusable flex h-7 w-7 items-center justify-center rounded-[6px] border border-[#2C2C2C] bg-[#1A1A1A]/90 text-white/70 transition-colors duration-150 ease-out hover:border-[#383838] hover:bg-[#222222] hover:text-white"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="custom-dark-scrollbar grid grid-cols-1 gap-x-6 overflow-y-auto px-3.5 pb-3 pt-11 md:grid-cols-3">
      <Section t="Video">
        <Row k="Resolution" v={width > 0 && height > 0 ? `${width}×${height}` : "—"} />
        <Row k="Frame Rate" v={snap?.frameRate && snap.frameRate > 0 ? `${snap.frameRate.toFixed(3)} fps` : "—"} />
        <Row k="HDR" v={snap ? hdr : "—"} />
        <Row k="Display" v={displayLabel} />
        <Row k="Element" v={elementLabel} />
      </Section>

      <Section t="Codecs">
        <Row k="Video" v={snap?.videoCodec || "—"} />
        <Row k="Audio" v={snap?.audioCodec || "—"} />
        {snap?.audioTrack ? <Row k="Track" v={snap.audioTrack} /> : null}
      </Section>

      <Section t="Adaptive Bitrate">
        <Row k="Bitrate" v={bps(bitrate)} />
        <Row
          k="Throughput"
          v={
            (() => {
              const base = bps(measured);
              if (base === "—") return base;
              try {
                if (video.paused && !video.seeking) return `${base} (idle)`;
              } catch {
                // ignore
              }
              return base;
            })()
          }
        />
        {recentBw != null && recentBw > 0 ? (
          <Row k="Session BW" v={bps(recentBw)} />
        ) : null}
        <Row k="Mode" v={snap ? (snap.autoEnabled ? "auto" : "locked") : "—"} />
        <Row
          k="Rung"
          v={levels.length > 0 && activeIdx >= 0 ? `${activeIdx + 1} of ${levels.length} · ${rungLabel(levels[activeIdx])}` : levels.length > 0 ? `auto · ${levels.length} rungs` : "—"}
        />
        <Row k="Encode QC" v={sampleStatus} warn={qualityStatus === "review"} />
        <Row k="Data rate" v={activeIdx >= 0 ? rungCost(levels[activeIdx]) : "—"} />
        {nextIdx >= 0 && levels[nextIdx] ? (
          <Row k="Next" v={`${rungLabel(levels[nextIdx])} · ${bps(levels[nextIdx]?.bitrate ?? null)}${nextIdx === activeIdx && snap?.autoEnabled ? " (held)" : ""}`} />
        ) : null}
        {/* ABR truth: EWMA estimate ABR uses vs panel goodput, cap state, frag age */}
        {snap?.decisionReason && <Row k="Quality decision" v={snap.decisionReason} />}
        {snap?.bandwidthEstimate != null ? (
          <Row k="ABR est" v={bps(snap.bandwidthEstimate)} />
        ) : null}
        {snap?.throughputJitter != null ? (
          <Row
            k="Jitter"
            v={`${(snap.throughputJitter * 100).toFixed(1)}%`}
          />
        ) : null}
        {snap?.dynamicHeadroom != null ? (
          <Row k={snap.engine === "native" ? "Est. reserve" : "Headroom"} v={`${snap.dynamicHeadroom.toFixed(2)}×`} />
        ) : null}
        {snap?.autoLevelCapping != null && snap.autoLevelCapping >= 0 ? (
          <Row k="Cap" v={`${snap.autoLevelCapping + 1} of ${levels.length}`} warn />
        ) : null}
        {snap?.maxAutoLevel != null && levels.length > 0 ? (
          <Row k="MaxAuto" v={`${snap.maxAutoLevel + 1} of ${levels.length}`} />
        ) : null}
        <Row k="Peak cap" v={peakCapLabel} />
        {snap?.lastFragAgeMs != null ? (
          <Row
            k="Frag age"
            v={`${(snap.lastFragAgeMs / 1000).toFixed(1)}s${(() => {
              try {
                if (video.paused && !video.seeking) return " (idle)";
              } catch {
                // ignore
              }
              return "";
            })()}`}
            warn={(() => {
              try {
                // Paused/buffer-full idle is expected, not a stall signal.
                if (video.paused || video.seeking) return false;
              } catch {
                // ignore
              }
              return snap.lastFragAgeMs > 30000;
            })()}
          />
        ) : (
          <Row
            k="Frag age"
            v={(() => {
              try {
                if (video.paused && !video.seeking) return "idle (no fetch)";
              } catch {
                // ignore
              }
              return "—";
            })()}
          />
        )}
        {/* FPS cap: only warn when actually capping below top. */}
        {snap?.fpsDropNoted &&
        snap?.maxAutoLevel != null &&
        levels.length > 0 &&
        snap.maxAutoLevel < levels.length - 1 ? (
          <Row k="FPS cap" v="held (drop noted)" warn />
        ) : null}
      </Section>

      <Section t="Buffer">
        <Row
          k="Forward"
          v={(() => {
            try {
              if (video.seeking) return `${fwd.toFixed(2)}s (seeking…)`;
            } catch {
              // ignore
            }
            return `${fwd.toFixed(2)}s (${(fwd / segDur).toFixed(1)} seg)`;
          })()}
          warn={(() => {
            try {
              // 0s immediately after seek is a transient refill, not a stall.
              if (video.seeking) return false;
            } catch {
              // ignore
            }
            return fwd < segDur;
          })()}
        />
        <Row k="Back" v={`${back.toFixed(2)}s`} />
        <Row k="Seg grid" v={`${segDur.toFixed(1)}s`} />
        <Row k="Size" v={bufSize} />
      </Section>

      <Section t="Frames">
        <Row k="Decoded" v={decoded} />
        <Row k="Dropped" v={dropped} warn={dropWarn} />
        <Row k="Drop Rate" v={dropPct} warn={dropWarn} />
      </Section>

      <Section t="Engine">
        <Row k="Engine" v={snap?.engineLabel || modeLabel} />
        <Row
          k="Player"
          v={
            snap?.playerVersion
              ? `v${snap.playerVersion}${snap?.gitSha ? ` (${snap.gitSha})` : process.env.NEXT_PUBLIC_GIT_SHA ? ` (${process.env.NEXT_PUBLIC_GIT_SHA})` : ""}`
              : "—"
          }
        />
        <Row k="Playhead" v={fmtTc(video.currentTime)} />
        <Row k="Duration" v={fmtTc(video.duration)} />
      </Section>

      <CapabilitySection video={video} />
      <FamilyDecisionSection video={video} levels={levels} activeIdx={activeIdx} />
      </div>
      </div>
    </div>
  );
}

function CheckRow({ k, ok, cause }: { k: string; ok: boolean | null; cause?: string }) {
  return (
    <div className="terminal flex items-baseline justify-between gap-3 py-[2px] text-[11px]">
      <span className="shrink-0 text-white/40">{k}</span>
      <span className={`flex items-center gap-1.5 break-all text-right ${ok === false ? "text-[#F59E0B]" : "text-white/90"}`}>
        {ok == null ? (
          <LoaderCircle className="h-3 w-3 text-white/40" aria-label="probing" />
        ) : ok ? (
          <Check className="h-3 w-3 text-[#33D17A]" aria-label="supported" />
        ) : (
          <X className="h-3 w-3 text-[#F59E0B]" aria-label="unsupported" />
        )}
        {cause ? <span>{cause}</span> : null}
      </span>
    </div>
  );
}

/** What THIS browser/display can do, with causes — refreshed on the tick. */
function CapabilitySection({ video }: { video: HTMLVideoElement }) {
  const report = getCapabilityReport(video);
  const cap = report?.capability ?? null;
  if (!cap) return null;
  return (
    <Section t="Capability">
      <CheckRow k="H.264" ok={cap.h264} />
      <CheckRow
        k="AV1"
        ok={cap.av1Verified ?? (cap.nativeHls ? (cap.av1 ?? null) : null)}
        cause={
          cap.av1Verified == null && !cap.nativeHls
            ? "unprobed"
            : undefined
        }
      />
      <CheckRow
        k="HEVC SDR"
        ok={cap.hevcVerified ?? (cap.nativeHls ? cap.hevc : null)}
        cause={
          cap.firefoxCapped
            ? "Firefox policy cap"
            : cap.hevcVerified == null && !cap.nativeHls
              ? "unprobed"
              : undefined
        }
      />
      <CheckRow
        k="HEVC HDR10"
        ok={cap.hevcHdr ?? (cap.nativeHls ? cap.hevc : null)}
        cause={cap.nativeHls && cap.hevcHdr == null ? "Apple stack trust" : undefined}
      />
      <CheckRow
        k="HEVC HLG"
        ok={cap.hevcHlg ?? (cap.nativeHls ? cap.hevc : null)}
        cause={cap.nativeHls && cap.hevcHlg == null ? "Apple stack trust" : undefined}
      />
      <CheckRow k="HDR display" ok={cap.hdr} />
      <CheckRow k="DV P5 / P8" ok={cap.dolbyVisionP5 || cap.dolbyVisionP8 ? true : cap.dolbyVisionP5 === false && cap.dolbyVisionP8 === false ? false : null} />
      <CheckRow k="Native HLS / MSE" ok={null} cause={`${cap.nativeHls ? "native" : "no-native"} / ${cap.mse ? "mse" : "no-mse"}`} />
      {cap.qualified === false ? (
        <Row k="Probes" v="incomplete — SDR-safe" warn />
      ) : null}
      {cap.firefoxCapped ? <Row k="Policy" v="Firefox capped to H.264" /> : null}
    </Section>
  );
}

/** Active family + why, recommended vs active rung. */
function FamilyDecisionSection({
  video,
  levels,
  activeIdx,
}: {
  video: HTMLVideoElement;
  levels: QualityLevel[];
  activeIdx: number;
}) {
  const report = getCapabilityReport(video);
  if (!report) return null;
  const rank = report.family ? FAMILY_PREFERENCE.indexOf(report.family) : -1;
  const recommended = report.startIndex;
  return (
    <Section t="Family decision">
      <Row
        k="Active"
        v={report.family ? `${report.family} · rank ${rank >= 0 ? rank + 1 : "?"}/${FAMILY_PREFERENCE.length}` : "combined master"}
      />
      {report.demoted.length > 0 ? (
        <Row k="Demoted" v={report.demoted.join(" to ")} warn />
      ) : null}
      <Row k="Offered" v={report.available.length > 0 ? report.available.join(", ") : "—"} />
      {recommended != null && recommended >= 0 && levels[recommended] ? (
        <Row
          k="Recommended"
          v={`${recommended + 1} of ${levels.length} · ${formatRenditionLabel(levels[recommended]?.width ?? null, levels[recommended]?.height ?? 0, familyCodecHdr(report.family).codec).tierShort}${activeIdx >= 0 && activeIdx !== recommended ? ` · active ${activeIdx + 1}` : ""}`}
        />
      ) : null}
    </Section>
  );
}
