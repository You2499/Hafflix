"use client";

import React, { useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useAuth } from "@/components/auth/AuthProvider";
import { StatsTableRow as Row, StatsTableSection as Section } from "@/components/player/StatsForNerds";
import { familyCodecHdr, formatDataPerHour, formatRenditionLabel } from "@/lib/formatters";
import type { QualityLevel } from "@/components/player/QualityMenu";
import type { PlaybackSnapshot } from "@/core/playback/playbackHandle";

interface RemotePayload {
  snap: PlaybackSnapshot;
  levels: QualityLevel[];
  meta: {
    playhead: number;
    duration: number | null;
    videoWidth: number;
    videoHeight: number;
    clientWidth: number;
    clientHeight: number;
    dpr: number;
    screenWidth: number | null;
    screenHeight: number | null;
    fwd: number;
    back: number;
    bufferedTotal: number;
    decoded: number | null;
    dropped: number | null;
    peakCap: number | null | undefined;
  };
  at: number;
}

function bps(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v) || v <= 0) return "—";
  return `${Math.round(v).toLocaleString("en-US")} bps`;
}

function fmtTc(s: number | null): string {
  if (s == null || !Number.isFinite(s) || s < 0) return "—";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = (s % 60).toFixed(1).padStart(4, "0");
  return `${h}:${String(m).padStart(2, "0")}:${sec}`;
}

function ageLabel(updatedAt: number, now: number): string {
  const s = Math.max(0, Math.round((now - updatedAt) / 1000));
  if (s < 5) return "live";
  if (s < 60) return `${s}s ago`;
  return `${Math.floor(s / 60)}m ago`;
}

/**
 * Admin "pull" of a viewer's live Stats-for-Nerds — the troubleshooting view
 * that replaces screenshots. Nothing streams unless an admin pull session is
 * live AND the viewer's player is playing; releasing (or expiry) stops the
 * viewer's publisher within seconds.
 */
export function UserLiveTab({ userId }: { userId: string }) {
  const { token } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, setNow] = useState(Date.now());

  const latest = useQuery(api.liveStats.latest, token ? { authToken: token, userId } : "skip");
  const requestPull = useMutation(api.liveStats.requestPull);
  const cancelPull = useMutation(api.liveStats.cancelPull);

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const run = async (fn: () => Promise<unknown>) => {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  };

  let parsed: RemotePayload | null = null;
  if (latest?.snapshot) {
    try {
      parsed = JSON.parse(latest.snapshot.payload) as RemotePayload;
    } catch {
      parsed = null;
    }
  }
  const pullLive = latest?.pull != null;
  const fresh = parsed != null && pullLive && Date.now() - (latest?.snapshot?.updatedAt ?? 0) < 8000;

  const snap = parsed?.snap ?? null;
  const meta = parsed?.meta ?? null;
  const levels = (parsed?.levels ?? []) as QualityLevel[];
  const activeIdx =
    snap && snap.currentLevel >= 0
      ? snap.currentLevel
      : snap && snap.loadLevel >= 0
        ? snap.loadLevel
        : -1;
  const { codec: famCodec } = familyCodecHdr(null);
  const rungLabel = (level: QualityLevel | undefined): string => {
    if (!level) return "?";
    const label = formatRenditionLabel(level.width ?? null, level.height, famCodec);
    return `${label.tierShort} (${level.width ?? "?"}×${level.height})`;
  };
  const width = snap?.width || meta?.videoWidth || 0;
  const height = snap?.height || meta?.videoHeight || 0;
  const bitrate = snap?.fragmentBitrate || snap?.currentBitrate || null;
  const bufBytes =
    meta && bitrate ? Math.round(((meta.bufferedTotal * bitrate) / 8)).toLocaleString("en-US") + " B" : "0 B";
  const segDur = snap?.segmentDuration || 6;
  const peakCapLabel =
    meta?.peakCap == null ? "n/a (no API)" : meta.peakCap === 0 ? "unlimited" : bps(meta.peakCap);
  const decoded = meta?.decoded;
  const dropped = meta?.dropped;
  const dropPct =
    decoded != null && dropped != null && decoded > 0
      ? `${((dropped / decoded) * 100).toFixed(3)}%`
      : "0.000%";

  return (
    <div className="space-y-4">
      <div className="rounded-[12px] border border-[#282828] bg-[#1A1A1A] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-sans text-[13px] font-semibold text-white">
              {pullLive ? (
                <>
                  Pull live{" "}
                  <span className="text-emerald-300">
                    · {parsed ? ageLabel(latest!.snapshot!.updatedAt, Date.now()) : "waiting for viewer…"}
                  </span>
                </>
              ) : (
                "No active pull"
              )}
            </p>
            <p className="mt-0.5 font-sans text-xs text-[#888888]">
              {pullLive
                ? "Streaming their Stats-for-Nerds while they play. Release when done — publishing stops within seconds."
                : "Streams their exact Stats-for-Nerds for 5 minutes. Nothing is sent unless they are playing right now."}
            </p>
          </div>
          {pullLive ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(() => cancelPull({ authToken: token!, userId }))}
              className="h-9 rounded-[10px] border border-[#333333] bg-[#1A1A1A] px-4 font-sans text-[13px] font-medium text-white transition-colors hover:border-[#555555] disabled:opacity-40"
            >
              Release pull
            </button>
          ) : (
            <button
              type="button"
              disabled={busy || !token}
              onClick={() => void run(() => requestPull({ authToken: token!, userId, ttlSec: 300 }))}
              className="h-9 rounded-[10px] bg-white px-4 font-sans text-[13px] font-semibold text-black transition-opacity disabled:opacity-40"
            >
              {busy ? "Requesting…" : "Pull live stats"}
            </button>
          )}
        </div>
        {error && <p className="mt-2 font-sans text-[13px] text-rose-300">{error}</p>}
      </div>

      {!parsed ? (
        <p className="font-sans text-[13px] text-[#666666] italic">
          {pullLive
            ? "Waiting for the viewer's player — ask them to press play. Snapshots land here every ~2s."
            : "No snapshot on file. Request a pull while they watch."}
        </p>
      ) : (
        <div className="terminal rounded-[14px] border border-[#2C2C2C] bg-[#141414] px-3.5 pb-3 pt-2.5">
          <div className="mb-1 flex items-center justify-between border-b border-[#262626] pb-1.5">
            <span className="font-sans text-[10px] font-semibold uppercase tracking-wider text-[#8E8E8E]">
              Their screen · {fresh ? "live" : "stale"}
            </span>
            <span className="tnum font-sans text-[11px] text-[#777777]">
              {ageLabel(latest!.snapshot!.updatedAt, Date.now())}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-x-6 md:grid-cols-3">
            <div>
              <Section t="Video">
                <Row k="Resolution" v={width > 0 && height > 0 ? `${width}×${height}` : "—"} />
                <Row k="Frame Rate" v={snap?.frameRate && snap.frameRate > 0 ? `${snap.frameRate.toFixed(3)} fps` : "—"} />
                <Row k="Display" v={meta?.screenWidth ? `${meta.screenWidth}×${meta.screenHeight} css · DPR ${meta.dpr}` : "—"} />
                <Row
                  k="Element"
                  v={
                    meta && meta.clientWidth > 0
                      ? `${meta.clientWidth}×${meta.clientHeight} css (${Math.round(meta.clientWidth * meta.dpr)}×${Math.round(meta.clientHeight * meta.dpr)} px)`
                      : "—"
                  }
                />
              </Section>
              <Section t="Codecs">
                <Row k="Video" v={snap?.videoCodec || "—"} />
                <Row k="Audio" v={snap?.audioCodec || "—"} />
                {snap?.audioTrack ? <Row k="Track" v={snap.audioTrack} /> : null}
              </Section>
            </div>
            <div>
              <Section t="Adaptive Bitrate">
                <Row k="Bitrate" v={bps(bitrate)} />
                <Row k="Throughput" v={bps(snap?.measuredBandwidth)} />
                <Row k="Mode" v={snap ? (snap.autoEnabled ? "auto" : "locked") : "—"} />
                <Row
                  k="Rung"
                  v={
                    levels.length > 0 && activeIdx >= 0
                      ? `${activeIdx + 1} of ${levels.length} · ${rungLabel(levels[activeIdx])}`
                      : "—"
                  }
                />
                <Row k="Data rate" v={activeIdx >= 0 ? formatDataPerHour(levels[activeIdx]?.averageBitrate ?? levels[activeIdx]?.bitrate ?? null) : "—"} />
                <Row k="ABR est" v={bps(snap?.bandwidthEstimate)} />
                <Row k="Jitter" v={snap?.throughputJitter != null ? `${(snap.throughputJitter * 100).toFixed(1)}%` : "—"} />
                <Row k="Headroom" v={snap?.dynamicHeadroom != null ? `${snap.dynamicHeadroom.toFixed(2)}× (telemetry)` : "—"} />
                <Row k="Peak cap" v={peakCapLabel} />
                <Row
                  k="Frag age"
                  v={
                    latest?.snapshot
                      ? `${((Date.now() - latest.snapshot.updatedAt) / 1000).toFixed(1)}s`
                      : "—"
                  }
                />
              </Section>
            </div>
            <div>
              <Section t="Buffer">
                <Row k="Forward" v={meta ? `${meta.fwd.toFixed(2)}s (${(meta.fwd / segDur).toFixed(1)} seg)` : "—"} />
                <Row k="Back" v={meta ? `${meta.back.toFixed(2)}s` : "—"} />
                <Row k="Seg grid" v={`${segDur.toFixed(1)}s`} />
                <Row k="Size" v={bufBytes} />
              </Section>
              <Section t="Frames">
                <Row k="Decoded" v={decoded != null ? decoded.toLocaleString() : "—"} />
                <Row k="Dropped" v={dropped != null ? dropped.toLocaleString() : "—"} />
                <Row k="Drop Rate" v={dropPct} />
              </Section>
              <Section t="Engine">
                <Row k="Engine" v={snap?.engineLabel || "—"} />
                <Row
                  k="Player"
                  v={snap?.playerVersion ? `v${snap.playerVersion}${snap?.gitSha ? ` (${snap.gitSha})` : ""}` : "—"}
                />
                <Row k="Playhead" v={fmtTc(meta?.playhead ?? null)} />
                <Row k="Duration" v={fmtTc(meta?.duration ?? null)} />
              </Section>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
