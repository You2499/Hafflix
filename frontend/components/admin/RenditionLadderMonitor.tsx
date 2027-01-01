"use client";

import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { Check } from "lucide-react";
import type { TelemetryMetrics } from "@/types/v3";
import type { LogEntry } from "@/hooks/useJobLogs";
import { formatBitrate, formatPercent, formatRenditionLabel } from "@/lib/formatters";

interface RenditionLadderMonitorProps {
  jobId: string;
  metrics: TelemetryMetrics | null;
  logs: LogEntry[];
  currentStage: string;
  status: string;
}

interface RungState {
  index: number;
  name: string;
  codec: string;
  percent: number;
  speed: string | null;
  bitrateKbps: number | null;
  targetKbps: number | null;
  time: string | null;
  chunk: string | null;
  state: "done" | "active" | "staged";
}

function parseDims(name: string): [number, number] {
  const match = name.match(/(\d+)\s*x\s*(\d+)/i);
  if (!match) return [0, 0];
  return [parseInt(match[1], 10), parseInt(match[2], 10)];
}

// Canonical labels come from the shared width-keyed table
// (lib/formatters.ts, mirrored by backend/app/encode/labels.py) — never
// from ad-hoc tier thresholds here.

export const RenditionLadderMonitor: React.FC<RenditionLadderMonitorProps> = memo(function RenditionLadderMonitor({
  jobId,
  metrics,
  logs,
  currentStage,
  status,
}) {
  const isRunning = status === "RUNNING";
  const isVideoStage = currentStage === "VIDEO";
  const isQualityStage = currentStage === "QUALITY_SEARCH";
  const showLadder = isVideoStage || isQualityStage || status === "COMPLETED" || [
    "AUDIO_DELIVERY", "PACKAGE", "HLS", "TRICKPLAY", "MANIFESTS", "QC", "BROWSER_QUALIFICATION", "PUBLISH",
  ].includes(currentStage);

  // Persistent rung memory: the visible log window is capped (2000 rows),
  // so completions from hours ago scroll out. Everything learned here is
  // accumulated and never forgotten while the job is mounted — completion,
  // best percent and names survive eviction. Reset only on job change.
  // `liveAt` records the EVENT time of the last in-flight (<100%) payload
  // per rung, so a re-encode (resume/retry) provably reopens its rungs:
  // fresh live telemetry always wins over the database seed below.
  const memoryRef = useRef<{
    jobId: string;
    done: Set<number>;
    pct: Map<number, number>;
    names: Map<number, string>;
    speed: Map<number, string>;
    bitrateKbps: Map<number, number>;
    targetKbps: Map<number, number>;
    time: Map<number, string>;
    chunk: Map<number, string>;
    liveAt: Map<number, number>;
    total: number;
    stagePct: number;
  }>({ jobId, done: new Set(), pct: new Map(), names: new Map(), speed: new Map(), bitrateKbps: new Map(), targetKbps: new Map(), time: new Map(), chunk: new Map(), liveAt: new Map(), total: 0, stagePct: 0 });

  if (memoryRef.current.jobId !== jobId) {
    memoryRef.current = { jobId, done: new Set(), pct: new Map(), names: new Map(), speed: new Map(), bitrateKbps: new Map(), targetKbps: new Map(), time: new Map(), chunk: new Map(), liveAt: new Map(), total: 0, stagePct: 0 };
  }

  // A rung counts as freshly in-flight when live telemetry arrived within
  // this window. Older payloads are history, not news.
  const LIVE_WINDOW_MS = 90_000;

  function eventTimeMs(entry: LogEntry): number {
    const parsed = Date.parse(entry.timestamp);
    return Number.isFinite(parsed) ? parsed : Date.now();
  }

  // Authoritative seed: rung names, VMAF targets and done-state come from
  // the database, not from capped log history. Polled so late completions
  // land even if their log rows scrolled away before mount.
  const [rungEpoch, setRungEpoch] = useState(0);
  useEffect(() => {
    let cancelled = false;
    let inflight = false;
    const controller = new AbortController();
    const load = async () => {
      if (inflight) return;
      inflight = true;
      try {
        const res = await fetch(`/api/v3/processing/${jobId}/renditions`, { cache: "no-store", signal: controller.signal });
        if (!res.ok || cancelled) return;
        const rows = (await res.json()) as Array<{
          index: number; codec: string; width: number; height: number; bitrate_bps: number; ready: boolean;
          tier_key?: string | null; display_label?: string | null;
        }>;
        if (cancelled || memoryRef.current.jobId !== jobId) return;
        const mem = memoryRef.current;
        const now = Date.now();
        for (const row of rows) {
          // Canonical label from the backend (single naming owner); the
          // parens keep true WxH parseable for the row renderer below.
          mem.names.set(row.index, row.display_label || `${String(row.codec).toUpperCase()} ${row.width}x${row.height}`);
          mem.targetKbps.set(row.index, Math.round((row.bitrate_bps || 0) / 1000));
          mem.total = Math.max(mem.total, row.index);
          // Database "ready" only counts when no FRESH in-flight telemetry
          // contradicts it. On resume/retry the rows stay ready=true while
          // their rebuild is running — without this guard the seed would
          // pin every rung to checked and swallow the live bars below.
          const lastLive = mem.liveAt.get(row.index) ?? 0;
          if (row.ready && now - lastLive > LIVE_WINDOW_MS) {
            mem.done.add(row.index);
            mem.pct.set(row.index, 100);
          }
        }
        setRungEpoch((epoch: number) => epoch + 1);
      } catch {
        // Live logs can still drive in-flight state.
      } finally {
        inflight = false;
      }
    };
    void load();
    const timer = window.setInterval(load, 15000);
    return () => {
      cancelled = true;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [jobId]);

  // Track the newest log id folded so re-renders don't reprocess history.
  const foldedIdRef = useRef<number>(-1);

  const rungs = useMemo<RungState[]>(() => {
    const mem = memoryRef.current;
    // Seed the rung count from live telemetry so the full ladder renders
    // even before any rung logs arrive.
    if (metrics?.rendition_total) mem.total = Math.max(mem.total, metrics.rendition_total);

    for (const entry of logs) {
      if (entry.id <= foldedIdRef.current) continue;
      foldedIdRef.current = Math.max(foldedIdRef.current, entry.id);
      if (entry.stage !== currentStage) continue;
      const payload = entry.payload;
      // Stage-level rollups (DEBUG "[VIDEO] Progress X%") carry no rung.
      if (!payload) {
        const stageMatch = entry.stage === currentStage && /\[VIDEO\] Progress ([\d.]+)%/.exec(entry.message);
        if (stageMatch) mem.stagePct = Math.max(mem.stagePct, parseFloat(stageMatch[1]));
        continue;
      }
      const idx = payload.rendition_index;
      if (idx == null) continue;
      if (payload.rendition_total) mem.total = payload.rendition_total;
      // Overall rollups carry no rung name — job-level only, never smeared.
      const rawName = payload.rendition;
      if (!rawName) continue;
      mem.names.set(idx, rawName);
      // Done ONLY from this stage's own completion signals.
      const stageOwnsEntry = entry.stage === currentStage;
      if (
        (stageOwnsEntry && entry.level === "SUCCESS" && isVideoStage) ||
        (payload.rendition_percent != null && payload.rendition_percent >= 100 && stageOwnsEntry)
      ) {
        mem.done.add(idx);
        mem.pct.set(idx, 100);
        continue;
      }
      // NOTE: no `if (done) continue` guard here — a seeded-done rung must
      // stay open to fresh in-flight telemetry (resume/retry re-encodes).
      if (payload.rendition_percent != null) {
        const pctValue = payload.rendition_percent;
        if (pctValue < 100) {
          // Fresh in-flight telemetry reopens the rung: it is being
          // (re-)encoded right now, regardless of what the database seed
          // claimed. Event time (not fold time) keeps folded history from
          // looking fresh. Overwrite pct outright — max() would pin it at
          // the stale seeded 100.
          mem.done.delete(idx);
          mem.pct.set(idx, pctValue);
          mem.liveAt.set(idx, eventTimeMs(entry));
        } else {
          mem.pct.set(idx, Math.max(mem.pct.get(idx) ?? 0, pctValue));
        }
      }
      if (typeof payload.speed === "string") mem.speed.set(idx, payload.speed);
      if (payload.bitrate_kbps != null) mem.bitrateKbps.set(idx, payload.bitrate_kbps);
      const target = (payload as TelemetryMetrics & { target_bitrate_kbps?: number }).target_bitrate_kbps;
      if (target != null) mem.targetKbps.set(idx, target);
      if (typeof payload.chunk === "string") mem.chunk.set(idx, payload.chunk);
      if (typeof payload.time === "string") mem.time.set(idx, payload.time);
    }

    const count = Math.max(mem.total, ...[...mem.names.keys(), ...mem.done, 0]);
    const list: RungState[] = [];
    for (let i = 1; i <= count; i += 1) {
      const pct = mem.done.has(i) ? 100 : mem.pct.get(i) ?? 0;
      const name = mem.names.get(i) ?? `Rung ${i}`;
      const fresh = !mem.done.has(i) && pct > 0;
      list.push({
        index: i,
        name,
        codec: name,
        percent: pct,
        speed: mem.speed.get(i) ?? null,
        bitrateKbps: mem.bitrateKbps.get(i) ?? null,
        targetKbps: mem.targetKbps.get(i) ?? null,
        time: mem.time.get(i) ?? null,
        chunk: mem.chunk.get(i) ?? null,
        state: mem.done.has(i) ? "done" : isRunning && isVideoStage && fresh ? "active" : pct > 0 ? "active" : "staged",
      });
    }
    list.sort((a, b) => a.index - b.index);
    return list;
  }, [logs, metrics, isRunning, isVideoStage, currentStage, rungEpoch]);

  if (!showLadder || rungs.length === 0) return null;

  // Audio deliveries ride the same telemetry but are tracks, not rungs:
  // dim-less rows (no WxH) count separately everywhere below.
  const isAudioRow = (r: RungState) => !/(\d+)\s*x\s*(\d+)/i.test(r.name);
  const videoRungs = rungs.filter((r) => !isAudioRow(r));
  const audioCount = rungs.length - videoRungs.length;
  const doneCount = videoRungs.filter((r) => r.state === "done").length;
  const activeCount = videoRungs.filter((r) => r.state === "active").length;
  const stagePct = memoryRef.current.stagePct;

  return (
    <div className="rounded-[14px] border border-[#222222] bg-[#141414] p-5 space-y-4 font-sans">
      <div className="flex items-center justify-between">
        <div>
          <span className="font-sans tnum text-[11px] font-semibold uppercase tracking-[0.08em] text-text-tertiary">
            Versions · live
          </span>
          <h3 className="mt-0.5 font-sans text-[15px] font-semibold text-white">
            {videoRungs.length}-Rung
            {audioCount > 0 && (
              <span className="tnum ml-2 font-sans text-xs font-normal text-text-tertiary">
                + {audioCount} audio
              </span>
            )}
          </h3>
        </div>
        <div className="tnum flex items-center gap-2 font-sans text-xs tabular-nums text-text-secondary">
          <span>
            {isVideoStage && isRunning
              ? `${activeCount} active · parallel${stagePct > 0 ? ` · stage ${formatPercent(stagePct, 0)}` : ""}`
              : `${doneCount}/${videoRungs.length} done`}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {(() => {
          const mid = Math.ceil(rungs.length / 2);
          const groups = [rungs.slice(0, mid), rungs.slice(mid)];
          return groups.map((items, gi) => (
            <div key={gi} className="space-y-2">
              <div className="space-y-2">
                {items.map((rung) => {
                  const [w, h] = parseDims(rung.name);
                  const label = formatRenditionLabel(w || null, h || null, rung.codec);
                  const res = w > 0 ? `${w}x${h}` : rung.name;
                  const isCurrent = rung.state === "active" && isRunning;
                  const isPast = rung.state === "done";
                  const clamped = Math.max(0, Math.min(100, rung.percent));
                  return (
                    <div
                      key={rung.index}
                      className={`relative overflow-hidden rounded-[8px] border flex items-center justify-between p-3 transition-colors duration-150 ease-out ${
                        isCurrent
                          ? "border-white bg-white/5"
                          : "border-[#222222] bg-[#181818]"
                      }`}
                    >
                      {isCurrent && (
                        <div
                          className="absolute inset-0 origin-left pointer-events-none bg-white/5 transition-transform duration-150 ease-linear"
                          style={{ transform: `scaleX(${clamped / 100})` }}
                        />
                      )}
                      <div className="relative z-10 flex items-center gap-3">
                        <span className="font-sans tnum text-[10px] text-text-tertiary tabular-nums w-4">
                          {rung.index}
                        </span>
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium text-xs text-white">
                              {h > 0 ? `${label.tierName} · ${label.codecLabel}` : rung.name}
                            </span>
                            {h > 0 && (
                              <span className="font-sans tnum text-[10px] text-text-secondary">({res})</span>
                            )}
                          </div>
                          <div className="mt-0.5 font-sans tnum text-[10px] text-text-tertiary tabular-nums">
                            {rung.targetKbps ? `Target ${formatBitrate(rung.targetKbps)}` : null}
                            {rung.targetKbps && rung.bitrateKbps ? " · " : null}
                            {rung.bitrateKbps ? `Now ${formatBitrate(rung.bitrateKbps)}` : null}
                            {rung.speed ? ` · ${rung.speed}` : null}
                            {rung.time ? ` · ${rung.time}` : null}
                            {rung.chunk && rung.state === "active" ? ` · chunk ${rung.chunk}` : null}
                          </div>
                        </div>
                      </div>
                      <div className="relative z-10">
                        {isPast ? (
                          <div className="flex h-5 w-5 items-center justify-center rounded-full bg-[#33D17A]/10 text-[#33D17A]">
                            <Check className="h-3 w-3" />
                          </div>
                        ) : isCurrent ? (
                          <div className="text-right font-sans tnum text-xs tabular-nums">
                            <span className="rounded-[4px] bg-white/10 px-2 py-0.5 text-[10px] font-semibold text-white">
                              {formatPercent(clamped, 1)}
                            </span>
                          </div>
                        ) : (
                          <span className="font-sans tnum text-[10px] text-text-tertiary">Waiting</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ));
        })()}
      </div>
    </div>
  );
});
