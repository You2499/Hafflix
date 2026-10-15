"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, ChevronRight, ThumbsDown, ThumbsUp } from "lucide-react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useAuth } from "@/components/auth/AuthProvider";
import { apiFetch } from "@/lib/api-client";
import { AnimatedNumber } from "@/components/primitives/AnimatedNumber";
import { TunerClearModal } from "@/components/admin/TunerClearModal";
import { SkeletonTable } from "@/components/primitives/Skeleton";
import { Dropdown } from "@/components/primitives/Dropdown";
import { renderChipIcon } from "@/lib/chip-icons";
import { scoreTunerRow, type CatalogVersion, type TunerRadarRow } from "@/lib/acquisition";
import {
  pickSpotlightSlate,
  scoreSpotlightCandidate,
  tasteAffinity01,
  viewerTasteCentroid,
  type SpotlightContext,
} from "@/lib/catalog-selectors";
import type { LibraryAsset } from "@/types/v3";

function normOf(vec: number[]): number {
  return Math.sqrt(vec.reduce((s, x) => s + x * x, 0));
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function TunerRadarRowCard({
  row,
  fit,
  posterUrl,
  processing,
  fresh,
}: {
  row: TunerRadarRow;
  fit: { score: number; reasons: string[]; excluded: boolean };
  posterUrl?: string | null;
  processing?: boolean;
  fresh?: boolean;
}) {
  const meta: string[] = [];
  if (row.release_year) meta.push(String(row.release_year));
  if (row.release_date && row.release_date.length >= 7) meta.push(row.release_date.slice(0, 7));
  if ((row.genres ?? []).length > 0) meta.push((row.genres ?? []).join(" · "));
  return (
    <div
      id={`tuner-row-${row.tmdb_id}`}
      className={`rounded-[12px] border bg-[#181818] p-3.5 transition-colors ${
        processing ? "border-emerald-500/50" : "border-[#2A2A2A]"
      }`}
    >
      <div className="flex gap-3.5">
        {posterUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={posterUrl}
            alt={`${row.title} poster`}
            loading="lazy"
            className="aspect-[2/3] w-20 shrink-0 self-start rounded-[8px] border border-[#2A2A2A] object-cover"
          />
        ) : (
          <div className="flex aspect-[2/3] w-20 shrink-0 items-center justify-center self-start rounded-[8px] border border-[#2A2A2A] bg-[#222222] text-[10px] text-[#777777]">
            No art
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <p className="break-words text-[14px] font-semibold text-white">{row.title}</p>
            <span className="tnum shrink-0 text-[11px] text-[#666666]">TMDB {row.tmdb_id}</span>
          </div>
          {meta.length > 0 && (
            <p className="mt-0.5 truncate font-sans text-[11px] text-[#777777]">{meta.join(" · ")}</p>
          )}
          {row.overview ? (
            <p className="mt-1.5 break-words font-sans text-[13px] leading-relaxed text-[#A8A8A8]">
              {row.overview}
            </p>
          ) : (
            <p className="mt-1.5 font-sans text-[12px] italic text-[#666666]">
              Synopsis arrives with the next embed run.
            </p>
          )}
          {row.status === "ranked" ? (
            <p className="mt-2 flex items-center gap-1 text-sm font-bold text-emerald-300">
              Net{" "}
              <AnimatedNumber
                value={`${row.demand >= 0 ? "+" : ""}${row.demand}`}
                digitClassName="text-emerald-300"
              />{" "}
              · <AnimatedNumber value={(row.wilson * 100).toFixed(0)} digitClassName="text-emerald-300" />
              % sure
              {processing && (
                <span className="ml-2 inline-flex items-center gap-1 rounded-[6px] bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                  processing now
                </span>
              )}
              {fresh && !processing && (
                <span className="ml-2 inline-flex items-center gap-1 rounded-[6px] bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                  <Check className="h-3 w-3" aria-hidden="true" /> just ranked
                </span>
              )}
            </p>
          ) : (
            <p className="mt-2 text-sm font-bold text-amber-300">
              {row.likes} {row.likes === 1 ? "like" : "likes"} · {row.nots}{" "}
              {row.nots === 1 ? "pass" : "passes"} · waiting to rank
              {processing && (
                <span className="ml-2 inline-flex items-center gap-1 rounded-[6px] bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                  processing now
                </span>
              )}
            </p>
          )}
          {row.status === "ranked" && (
            <div className="tnum mt-2 flex flex-wrap gap-1.5 text-[11px]">
              <span className="flex items-center gap-1 rounded-[6px] bg-[#1E1E1E] px-2 py-1 text-[#B0B0B0]">
                Taste match <AnimatedNumber value={row.affinity.toFixed(2)} />
              </span>
              <span className="flex items-center gap-1 rounded-[6px] bg-[#1E1E1E] px-2 py-1 text-[#B0B0B0]">
                New to catalog <AnimatedNumber value={row.novelty.toFixed(2)} />
              </span>
              <span className="flex items-center gap-2 rounded-[6px] bg-[#1E1E1E] px-2 py-1 text-[#B0B0B0]">
                <span className="inline-flex items-center gap-1">
                  <ThumbsUp className="h-3 w-3" aria-hidden="true" />
                  <AnimatedNumber value={row.likes} />
                </span>
                <span className="inline-flex items-center gap-1">
                  <ThumbsDown className="h-3 w-3" aria-hidden="true" />
                  <AnimatedNumber value={row.nots} />
                </span>
              </span>
            </div>
          )}
          <div className="mt-2 flex flex-wrap gap-1.5">
            {fit.reasons.map((r, i) => (
              <span
                key={`${i}-${r.slice(0, 12)}`}
                className="rounded-[6px] border border-[#2A2A2A] bg-[#1E1E1E] px-1.5 py-0.5 text-[11px] text-[#B0B0B0]"
              >
                {r}
              </span>
            ))}
          </div>
          <p className="mt-2 inline-flex items-center gap-0.5 text-[11px] text-[#666666]">
            Add it via Admin <ChevronRight className="h-3 w-3" aria-hidden="true" /> Ingest{" "}
            <ChevronRight className="h-3 w-3" aria-hidden="true" /> TMDB import.
          </p>
        </div>
      </div>
    </div>
  );
}

function CandidateSkeletonGrid() {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Ranking candidates">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="animate-pulse rounded-[12px] border border-[#242424] bg-[#181818] p-3">
          <div className="aspect-[2/3] w-full rounded-[8px] bg-[#242424]" />
          <div className="mt-3 h-4 w-3/4 rounded bg-[#242424]" />
          <div className="mt-2 h-3 w-1/2 rounded bg-[#242424]" />
        </div>
      ))}
    </div>
  );
}

function StatTile({ label, value, sub }: { label: string; value: string; sub?: React.ReactNode }) {
  return (
    <div className="rounded-[12px] border border-[#282828] bg-[#1A1A1A] px-4 py-3">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-[#777777]">{label}</p>
      <p className="tnum mt-1 text-xl font-semibold text-white">{value}</p>
      {sub && <p className="mt-0.5 text-[11px] text-[#888888]">{sub}</p>}
    </div>
  );
}

function Section({
  title,
  desc,
  children,
}: {
  title: string;
  desc?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-[14px] border border-[#222222] bg-[#161616] p-4 sm:p-5">
      <h3 className="font-sans text-[14px] font-semibold text-white">{title}</h3>
      {desc && <p className="mt-0.5 font-sans text-xs text-[#A8A8A8]">{desc}</p>}
      <div className="mt-4">{children}</div>
    </div>
  );
}

/**
 * Intelligence observatory — strictly read-only. Every number derives live
 * from Convex tables and the same scoring functions the home page uses, so
 * what admins see here is what viewers get. No mutations, no pins, no edits.
 */
export function IntelligenceManager() {
  const { token } = useAuth();
  const movies = useQuery(api.movies.listPublished);
  const directory = useQuery(
    api.adminUsers.adminList,
    token ? { authToken: token } : "skip",
  );
  const [profileId, setProfileId] = useState<string | null>(null);

  // The topmost directory entry is the default selection — resolve it ONCE
  // here so every downstream query (history, watchlist, continue, picks)
  // follows the same profile the dropdown displays. Keying queries off the
  // raw `profileId` state left them skipped while the UI showed a viewer.
  const viewersList = useMemo(() => directory ?? [], [directory]);
  const resolvedProfileId = profileId ?? viewersList[0]?._id ?? null;

  const history = useQuery(api.history.list, resolvedProfileId ? { userId: resolvedProfileId } : "skip");
  const watchlist = useQuery(api.watchlist.list, resolvedProfileId ? { userId: resolvedProfileId } : "skip");
  const continueRows = useQuery(
    api.continueWatching.list,
    resolvedProfileId ? { userId: resolvedProfileId } : "skip",
  );
  const picks = useQuery(
    api.spotlight.recentPicks,
    resolvedProfileId ? { limit: 14, userId: resolvedProfileId } : "skip",
  );
  const overview = useQuery(api.adminUsers.overview, token ? { authToken: token } : "skip");
  const tunerSummary = useQuery(api.tuner.summary);


  const library: LibraryAsset[] = useMemo(() => {
    if (!movies) return [];
    return movies.map(
      (m) =>
        ({
          id: m.assetId,
          title: m.title,
          durationSeconds: m.durationSeconds,
          posterUrl: m.posterUrl ?? null,
          backdropUrl: m.backdropUrl ?? null,
          titleTreatmentUrl: m.titleTreatmentUrl ?? null,
          masterManifestUrl: `/media/${m.assetId}/master.m3u8`,
          quality: {
            resolution: m.qualityBadges?.resolution ?? "",
            tierKey: m.qualityBadges?.tierKey,
            hdr: m.qualityBadges?.hdr ?? null,
            dolbyVision: m.qualityBadges?.dolbyVision ?? false,
            audioLabel: m.qualityBadges?.audioLabel,
            audioChannels: m.qualityBadges?.audioChannels,
            fps: m.qualityBadges?.fps,
            languages: m.qualityBadges?.languages ?? [],
          },
          releaseYear: m.releaseYear ?? null,
          synopsis: m.synopsis ?? null,
          genres: m.genres ?? [],
          runtimeMin: m.runtimeMin ?? null,
          embedding: m.embedding ?? null,
          thematic_rails: m.thematicRails ?? [],
          thematicRails: m.thematicRails ?? [],
          spotlight_chips: m.spotlightChips ?? [],
          spotlightChips: m.spotlightChips ?? [],
        }) as LibraryAsset,
    );
  }, [movies]);

  const publishedAt = useMemo(() => {
    const map: Record<string, number> = {};
    for (const m of movies ?? []) {
      if (typeof m.publishedAt === "number") map[m.assetId] = m.publishedAt;
    }
    return map;
  }, [movies]);

  // ── Global engine stats ──
  const globalStats = useMemo(() => {
    const withVec = library.filter((a) => (a.embedding?.length ?? 0) > 0);
    const dims = new Set(withVec.map((a) => a.embedding!.length));
    const rails = library.filter(
      (a) => (a.thematicRails?.length ?? 0) > 0 || (a.thematic_rails?.length ?? 0) > 0,
    );
    const chips = library.filter(
      (a) => (a.spotlightChips?.length ?? 0) >= 2 || (a.spotlight_chips?.length ?? 0) >= 2,
    );
    const hooks = library.flatMap((a) => a.spotlightChips ?? a.spotlight_chips ?? []);
    const hookTexts = hooks.map((c) => c.text.trim().toLowerCase()).filter(Boolean);
    const dupes = hookTexts.length - new Set(hookTexts).size;
    return {
      total: library.length,
      withVec: withVec.length,
      dims: [...dims].join(", ") || "—",
      rails: rails.length,
      chips: chips.length,
      dupes,
    };
  }, [library]);

  // ── Catalog similarity: nearest neighbor per title ──
  const neighbors = useMemo(() => {
    const vecs = library.filter((a) => (a.embedding?.length ?? 0) > 0);
    return vecs.map((a) => {
      let best: { title: string; score: number } | null = null;
      for (const b of vecs) {
        if (b.id === a.id || b.embedding!.length !== a.embedding!.length) continue;
        const s = dot(a.embedding!, b.embedding!);
        if (!best || s > best.score) best = { title: b.title, score: s };
      }
      return {
        asset: a,
        dim: a.embedding!.length,
        norm: normOf(a.embedding!),
        best,
      };
    });
  }, [library]);

  // ── Per-profile taste lab ──
  const viewers = viewersList;
  const activeProfile = resolvedProfileId;
  const completed = useMemo(
    () => (history ?? []).filter((h) => h.completed),
    [history],
  );
  // Taste prefers the history row's own vector, but falls back to the live
  // movies table by assetId: rows recorded before vectors existed (or while
  // the movie doc was momentarily missing) still count. Viewing history is
  // never deleted with titles, so taste survives catalog churn.
  const moviesById = useMemo(() => {
    const map = new Map<string, (typeof library)[number]>();
    for (const a of library) map.set(a.id, a);
    return map;
  }, [library]);
  const centroidSources = useMemo(() => {
    const out: Array<{ title: string; from: "history" | "catalog" }> = [];
    for (const h of completed) {
      const rowVec = (h as { embedding?: number[] }).embedding;
      if (Array.isArray(rowVec) && rowVec.length > 0) {
        out.push({ title: (h.movie as { title?: string } | undefined)?.title ?? h.assetId, from: "history" });
        continue;
      }
      const live = moviesById.get(h.assetId);
      const liveVec = live?.embedding;
      if (live && Array.isArray(liveVec) && liveVec.length > 0) {
        out.push({ title: live.title, from: "catalog" });
      }
    }
    return out;
  }, [completed, moviesById]);
  const taste = useMemo(() => {
    const vecs: number[][] = [];
    for (const h of completed) {
      const rowVec = (h as { embedding?: number[] }).embedding;
      if (Array.isArray(rowVec) && rowVec.length > 0) {
        vecs.push(rowVec);
        continue;
      }
      const liveVec = moviesById.get(h.assetId)?.embedding;
      if (Array.isArray(liveVec) && liveVec.length > 0) vecs.push(liveVec);
    }
    return viewerTasteCentroid(vecs);
  }, [completed, moviesById]);

  const profileCtx: SpotlightContext = useMemo(() => {
    const continueIds = new Set((continueRows ?? []).map((i) => i.assetId));
    return {
      watchlistIds: (watchlist ?? []).map((w) => w.assetId),
      completedIds: completed.map((h) => h.assetId),
      publishedAt,
      urgentResumeIds: (continueRows ?? [])
        .filter((i) => !i.completed && i.duration_seconds > 0 && i.position_seconds / i.duration_seconds >= 0.8)
        .map((i) => i.assetId),
      recentPicks: (picks ?? []).map((p) => ({ assetId: p.assetId, pickedAt: p.pickedAt })),
      viewerTasteVector: taste,
      tab: "home",
    };
  }, [watchlist, completed, publishedAt, continueRows, picks, taste]);

  const slateScores = useMemo(() => {
    if (!movies) return null;
    const continueIds = new Set((continueRows ?? []).map((i) => i.assetId));
    const rows = library
      .filter((a) => (a.genres ?? []).some((g) => g.trim()))
      .map((a) => scoreSpotlightCandidate(a, library, continueIds, profileCtx))
      .sort((x, y) => y.total - x.total);
    const predicted = pickSpotlightSlate(library, continueIds, "", "all", profileCtx)[0] ?? null;
    return { rows, predicted };
  }, [movies, library, continueRows, profileCtx]);

  // ── Acquisition Radar v2: Tuner votes ONLY (no catalog seeds, no fixed weights) ──
  // Votes land in Convex the moment a viewer rates. Embeddings run ONLY here,
  // on explicit admin action — the model never sits in RAM otherwise.
  const tunerVotesAll = useQuery(api.tuner.listAll);
  const [radarRows, setRadarRows] = useState<TunerRadarRow[] | null>(null);
  const [radarLoading, setRadarLoading] = useState(false);
  const [radarError, setRadarError] = useState<string | null>(null);
  const [radarSort, setRadarSort] = useState<"demand" | "wilson" | "affinity">("demand");
  const [pool, setPool] = useState<{
    total: number;
    embedded: number;
    pending: number;
    model_loaded: boolean;
    diversity?: { decades: Record<string, number>; genres: Record<string, number> };
  } | null>(null);
  const [embedRunning, setEmbedRunning] = useState(false);
  const [embedMsg, setEmbedMsg] = useState<string | null>(null);
  const [clearOpen, setClearOpen] = useState(false);

  const refreshPool = useCallback(async () => {
    try {
      const status = await apiFetch<{
        total: number;
        embedded: number;
        pending: number;
        model_loaded: boolean;
        diversity?: { decades: Record<string, number>; genres: Record<string, number> };
      }>("/api/v3/assets/tuner/pool/status", { cache: "no-store" }, 1, 250, 15_000);
      setPool(status);
    } catch {
      setPool(null);
    }
  }, []);

  useEffect(() => {
    void refreshPool();
  }, [refreshPool]);

  const [jobProgress, setJobProgress] = useState<{
    done: number;
    total: number;
    failed: number;
    current: number | null;
    stage: string | null;
  } | null>(null);
  const [jobCurrent, setJobCurrent] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // Follow mode: while a job runs, keep the title being processed in view.
  // Otherwise the list is free-scroll — nothing ever yanks it.
  useEffect(() => {
    if (!embedRunning || jobCurrent == null) return;
    const el = document.getElementById(`tuner-row-${jobCurrent}`);
    if (el && listRef.current?.contains(el)) {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [embedRunning, jobCurrent]);
  // Titles pending when the current run started. Completed ones keep
  // showing INSIDE Pending with live numbers until the run ends — that's the
  // whole point of the flip animations. Cleared on finish/stop/error.
  const [runBaseline, setRunBaseline] = useState<number[] | null>(null);

  const rankedRadarV2 = useMemo(() => {
    if (!radarRows) return null;
    const rows = radarRows
      .filter((r) => r.status === "ranked")
      .sort((a, b) => {
        if (radarSort === "wilson") return b.wilson - a.wilson;
        if (radarSort === "affinity") return b.affinity - a.affinity;
        return b.demand - a.demand || b.wilson - a.wilson;
      });
    return rows.map((row) => ({ row, fit: scoreTunerRow(row) }));
  }, [radarRows, radarSort]);

  const pendingRadarV2 = useMemo(() => {
    if (!radarRows) return null;
    return radarRows
      .filter((r) => r.status === "pending")
      .sort((a, b) => b.voters - a.voters || b.demand - a.demand)
      .map((row) => ({ row, fit: scoreTunerRow(row) }));
  }, [radarRows]);

  // Just-ranked this run: finished titles stay visible inside Pending with
  // their fresh numbers (animated) instead of vanishing to Ranked mid-read.
  const justRankedV2 = useMemo(() => {
    if (!radarRows || !runBaseline) return [];
    const base = new Set(runBaseline);
    return radarRows
      .filter((r) => r.status === "ranked" && base.has(r.tmdb_id))
      .sort((a, b) => b.demand - a.demand || b.wilson - a.wilson)
      .map((row) => ({ row, fit: scoreTunerRow(row) }));
  }, [radarRows, runBaseline]);

  const justRankedIds = useMemo(() => new Set(justRankedV2.map(({ row }) => row.tmdb_id)), [justRankedV2]);

  const visibleRankedV2 = useMemo(
    () => (rankedRadarV2 ?? []).filter(({ row }) => !justRankedIds.has(row.tmdb_id)),
    [rankedRadarV2, justRankedIds],
  );

  // Display order = processing order: ranked in current sort, then pending.
  // The embed job chews this exact queue first-to-last so the panel can
  // follow which title is being processed right now.
  const displayQueue = useMemo(() => {
    const ids: number[] = [];
    for (const { row } of rankedRadarV2 ?? []) ids.push(row.tmdb_id);
    for (const { row } of pendingRadarV2 ?? []) ids.push(row.tmdb_id);
    return [...new Set(ids)];
  }, [rankedRadarV2, pendingRadarV2]);

  const runEmbeddings = useCallback(async () => {
    if (embedRunning || displayQueue.length === 0) return;
    setEmbedRunning(true);
    setEmbedMsg(null);
    setJobProgress({ done: 0, total: displayQueue.length, failed: 0, current: null, stage: "starting" });
    try {
      const ids = displayQueue;
      // Start is instant — the model runs in a background job (first run
      // loads 1.4G, takes minutes). Poll for progress below.
      const started = await apiFetch<{ job_id: string }>(
        "/api/v3/assets/tuner/embed/run",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tmdb_ids: ids }),
          cache: "no-store",
        },
        1,
        250,
        30_000,
      );
      const jobId = started.job_id;
      setRunBaseline(ids.filter((id) => (pendingRadarV2 ?? []).some(({ row }) => row.tmdb_id === id)));
      for (let i = 0; i < 1200; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        const job = await apiFetch<{
          state: string;
          done: number;
          failed: number;
          total: number;
          pending: number;
          current: number | null;
          stage?: string | null;
          stuck_seconds?: number;
          error?: string | null;
        }>(
          `/api/v3/assets/tuner/embed/job/${jobId}`,
          { cache: "no-store" },
          1,
          250,
          15_000,
        );
        const finished = job.done + job.failed;
        setJobProgress({
          done: job.done,
          total: job.total,
          failed: job.failed,
          current: job.current,
          stage: job.stage ?? null,
        });
        setJobCurrent(job.current ?? null);
        // Live glide: finished titles move Pending → Ranked mid-run.
        // Quiet = no skeleton flash, list stays put.
        if (i % 5 === 4) await runRadarV2(true);
        setEmbedMsg(
          `Job ${jobId.slice(0, 6)} · ${finished}/${job.total} ranked` +
            (job.failed > 0 ? ` · ${job.failed} failed` : "") +
            (job.error ? ` · ${job.error}` : ""),
        );
        await refreshPool();
        if (job.state !== "running") {
          if (job.state === "stopped") setEmbedMsg("Stopped by admin — model flushed.");
          break;
        }
      }
      await runRadarV2();
      setRunBaseline(null);
    } catch (e) {
      const msg = e instanceof Error ? `Embed run failed: ${e.message}` : "Embed run failed";
      setEmbedMsg(msg);
      setRunBaseline(null);
    } finally {
      setEmbedRunning(false);
      setJobCurrent(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedRunning, displayQueue, refreshPool, pendingRadarV2]);

  const killModel = useCallback(async () => {
    try {
      await apiFetch(
        "/api/v3/assets/tuner/embed/kill",
        { method: "POST", cache: "no-store" },
        1,
        250,
        30_000,
      );
      setEmbedMsg("Model flushed from RAM.");
    } catch (e) {
      setEmbedMsg(e instanceof Error ? `Kill failed: ${e.message}` : "Kill failed");
    } finally {
      await refreshPool();
    }
  }, [refreshPool]);

  const [acquiredCount, setAcquiredCount] = useState(0);
  const [catalogVersion, setCatalogVersion] = useState<CatalogVersion | null>(null);
  const [radarTab, setRadarTab] = useState<"pending" | "ranked">("pending");
  const [reevalNote, setReevalNote] = useState<string | null>(null);

  const runRadarV2 = useCallback(async (quiet?: boolean) => {
    if (radarLoading) return;
    if (!tunerVotesAll || tunerVotesAll.length === 0) {
      setRadarRows([]);
      setAcquiredCount(0);
      return;
    }
    // Quiet refresh keeps the stale list on screen (no skeleton flash) —
    // used for live Pending → Ranked movement mid-run.
    if (!quiet) setRadarLoading(true);
    setRadarError(null);
    try {
      const users: Record<string, { liked: number[]; disliked: number[] }> = {};
      const titles: Record<number, string> = {};
      for (const v of tunerVotesAll) {
        const entry = users[v.userId] ?? { liked: [], disliked: [] };
        if (v.signal === "like") entry.liked.push(v.tmdbId);
        else entry.disliked.push(v.tmdbId);
        users[v.userId] = entry;
        if (v.title) titles[v.tmdbId] = v.title;
      }
      const res = await apiFetch<{
        rows: TunerRadarRow[];
        acquired: number;
        catalog_version: CatalogVersion;
      }>(
        "/api/v3/assets/radar/tuner",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ users, titles }),
          cache: "no-store",
        },
        1,
        400,
        60_000,
      );
      setRadarRows(Array.isArray(res.rows) ? res.rows : []);
      setAcquiredCount(res.acquired ?? 0);
      setCatalogVersion(res.catalog_version ?? null);
    } catch (e) {
      setRadarError(e instanceof Error ? e.message : "Radar failed");
      if (!quiet) setRadarRows(null);
    } finally {
      setRadarLoading(false);
    }
  }, [tunerVotesAll, radarLoading]);

  useEffect(() => {
    if (tunerVotesAll !== undefined) void runRadarV2();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tunerVotesAll]);

  // Catalog-change watch: when ingest lands new READY titles, stored scores
  // (novelty especially) are stale. Re-rank is a fast recompute — no model.
  // Debounced by version stability: only refire after the version settles.
  useEffect(() => {
    if (tunerVotesAll === undefined || (tunerVotesAll?.length ?? 0) === 0) return;
    let cancelled = false;
    let lastSeen: string | null = null;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      if (cancelled) return;
      try {
        const v = await apiFetch<CatalogVersion>(
          "/api/v3/library/version",
          { cache: "no-store" },
          0,
          0,
          10_000,
        );
        if (cancelled) return;
        if (catalogVersion && v.etag !== catalogVersion.etag) {
          if (lastSeen === v.etag) {
            // Stable across two polls → ingest wave settled, re-evaluate.
            const before = catalogVersion.count;
            const gained = v.count - before;
            setReevalNote(
              gained > 0
                ? `${gained} new ${gained === 1 ? "movie" : "movies"} landed — scores re-checked`
                : "Catalog changed — scores re-checked",
            );
            await runRadarV2();
            if (!cancelled) {
              setTimeout(() => !cancelled && setReevalNote(null), 8000);
            }
            lastSeen = null;
          } else {
            lastSeen = v.etag;
          }
        } else if (!catalogVersion && v.etag) {
          setCatalogVersion(v);
        } else {
          lastSeen = null;
        }
      } catch {
        // Version probe is best-effort; radar still refreshes on votes/jobs.
      }
    };
    const id = setInterval(() => void tick(), 10000);
    return () => {
      cancelled = true;
      clearInterval(id);
      if (settleTimer) clearTimeout(settleTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tunerVotesAll, catalogVersion]);

  if (movies === undefined) {
    return <SkeletonTable rows={6} label="Loading intelligence" />;
  }

  return (
    <div className="space-y-6">
      {/* Engine status */}
      <Section
        title="Engine status"
        desc="Live coverage of the 256d multimodal space. Vertex AI · gemini-3.8-flash · 65/35 text/vision fusion · Document prompt."
      >
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <StatTile label="Titles" value={String(globalStats.total)} sub="published" />
          <StatTile
            label="Vectors"
            value={`${globalStats.withVec}/${globalStats.total}`}
            sub={`dim ${globalStats.dims}`}
          />
          <StatTile label="Rails assigned" value={`${globalStats.rails}/${globalStats.total}`} sub="single-primary" />
          <StatTile label="Chip pairs" value={`${globalStats.chips}/${globalStats.total}`} sub="A + B present" />
          <StatTile
            label="Hook collisions"
            value={String(globalStats.dupes)}
            sub={
              globalStats.dupes === 0 ? (
                <span className="inline-flex items-center gap-1">
                  catalog-unique <Check className="h-3 w-3" aria-hidden="true" />
                </span>
              ) : (
                "needs re-roll"
              )
            }
          />
          <StatTile
            label="Taste weight"
            value="+50"
            sub="affinity cap on hero"
          />
        </div>
      </Section>

      {/* How it works */}
      <Section
        title="How a title becomes a recommendation"
        desc="The exact pipeline, with the live formulas. Nothing here is editable — it documents behavior."
      >
        <ol className="grid gap-3 font-sans text-[13px] leading-relaxed text-[#C9C9C9] md:grid-cols-2">
          <li className="rounded-[10px] border border-[#282828] bg-[#1A1A1A] p-3.5">
            <p className="font-semibold text-white">1 · Four pillars in</p>
            <p className="mt-1">
              Subtitle dialogue (3-act sample + keywords), audio layout, aspect-ratio canvas, TMDB
              dossier — fused into one document plus trickplay keyframes.
            </p>
          </li>
          <li className="rounded-[10px] border border-[#282828] bg-[#1A1A1A] p-3.5">
            <p className="font-semibold text-white">2 · One 256d vector out</p>
            <p className="mt-1 font-mono text-[12px]">
              V = norm(0.65·V<sub>text</sub> + 0.35·V<sub>vis</sub>) — cosine similarity is a dot
              product, affinity = clamp((dot − 0.50) / 0.45).
            </p>
          </li>
          <li className="rounded-[10px] border border-[#282828] bg-[#1A1A1A] p-3.5">
            <p className="font-semibold text-white">3 · Taste centroid per profile</p>
            <p className="mt-1">
              Normalized mean of completed-title vectors, recomputed on every watch. Zero server
              round-trips — the browser reranks instantly.
            </p>
          </li>
          <li className="rounded-[10px] border border-[#282828] bg-[#1A1A1A] p-3.5">
            <p className="font-semibold text-white">4 · Slate scoring decides the hero</p>
            <p className="mt-1">
              Freshness +50, artwork +48, urgency +30, taste up to +50, minus fatigue and rotation
              decay. The breakdown table below shows every point.
            </p>
          </li>
        </ol>
      </Section>

      {/* Catalog vectors */}
      <Section
        title="Catalog vectors"
        desc="Stored embedding, norm (must read ~1.0), and nearest catalog neighbor — what each title is closest to in taste space."
      >
        <div className="overflow-x-auto rounded-[12px] border border-[#242424]">
          <table className="w-full min-w-[760px] text-left font-sans text-[13px]">
            <thead>
              <tr className="h-10 border-b border-[#242424] bg-[#141414]/90 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
                <th className="px-4 font-medium">Title</th>
                <th className="px-4 font-medium">Shelf</th>
                <th className="px-4 font-medium">Chips</th>
                <th className="px-4 font-medium">Vector</th>
                <th className="px-4 font-medium">Nearest neighbor</th>
              </tr>
            </thead>
            <tbody>
              {neighbors.map(({ asset, dim, norm, best }) => {
                const chips = asset.spotlightChips ?? asset.spotlight_chips ?? [];
                return (
                  <tr key={asset.id} className="border-b border-[#1E1E1E] last:border-0">
                    <td className="px-4 py-3 font-medium text-white">{asset.title}</td>
                    <td className="px-4 py-3 text-[#B0B0B0]">
                      {asset.thematicRails?.[0] ?? asset.thematic_rails?.[0] ?? "—"}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-col gap-1">
                        {chips.map((c, i) => (
                          <span key={i} className="inline-flex items-center gap-1.5 text-xs text-[#C9C9C9]">
                            {renderChipIcon(c.icon, "h-3.5 w-3.5")}
                            <span className="truncate">{c.text}</span>
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="tnum px-4 py-3 text-[#B0B0B0]">
                      {dim}d · ‖v‖={norm.toFixed(3)}
                    </td>
                    <td className="px-4 py-3 text-[#B0B0B0]">
                      {best ? (
                        <>
                          {best.title}{" "}
                          <span className="tnum text-[#777777]">dot {best.score.toFixed(2)}</span>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>

      {/* Per-profile lab */}
      <Section
        title="Per-profile taste lab"
        desc="Pick a profile to see its centroid affinities, the predicted hero, and the exact point breakdown behind it."
      >
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div className="w-64">
            <Dropdown
              value={activeProfile ?? ""}
              options={(viewers ?? []).map((u) => ({
                value: String(u._id),
                label: `${u.username} (${u.role})`,
              }))}
              onChange={(v) => setProfileId(v || null)}
              ariaLabel="Intelligence profile"
              placeholder="Select profile…"
              loading={directory === undefined}
            />
          </div>
          <span className="text-xs text-[#777777]">
            {completed.length} completed ·{" "}
            {taste
              ? `${taste.length}d centroid from ${centroidSources.length} title${centroidSources.length === 1 ? "" : "s"}`
              : "no taste yet (cold start)"}
          </span>
        </div>
        {taste && centroidSources.length > 0 && (
          <p className="mb-4 text-xs text-[#888888]">
            Centroid built from:{" "}
            {centroidSources.map((s, i) => (
              <span key={i}>
                {i > 0 && ", "}
                <span className="text-[#B0B0B0]">{s.title}</span>
                {s.from === "catalog" && <span className="text-[#666666]"> (vector backfilled from catalog)</span>}
              </span>
            ))}
            . History rows are never deleted with titles, so taste survives catalog churn.
          </p>
        )}

        {history === undefined ? (
          <SkeletonTable rows={3} label="Loading profile" />
        ) : (
          <>
            <div className="mb-4 space-y-2">
              {library
                .filter((a) => (a.embedding?.length ?? 0) > 0 && taste && a.embedding!.length === taste.length)
                .map((a) => {
                  const aff = tasteAffinity01(a.embedding, taste!);
                  return (
                    <div key={a.id} className="flex items-center gap-3">
                      <span className="w-56 truncate text-[13px] text-[#C9C9C9]">{a.title}</span>
                      <div className="h-2 flex-1 overflow-hidden rounded-full bg-[#242424]">
                        <div
                          className="h-full rounded-full bg-emerald-500/80"
                          style={{ width: `${Math.round(aff * 100)}%` }}
                        />
                      </div>
                      <span className="tnum w-24 text-right text-xs text-[#888888]">
                        dot {(taste ? dot(a.embedding!, taste!) : 0).toFixed(2)} · +{Math.round(aff * 50)}
                      </span>
                    </div>
                  );
                })}
              {(!taste || completed.length === 0) && (
                <p className="text-xs italic text-[#666666]">
                  Cold profile — hero falls back to freshness and artwork until something is finished.
                </p>
              )}
            </div>

            {slateScores && (
              <div className="overflow-x-auto rounded-[12px] border border-[#242424]">
                <table className="w-full min-w-[760px] text-left font-sans text-[13px]">
                  <thead>
                    <tr className="h-10 border-b border-[#242424] bg-[#141414]/90 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
                      <th className="px-4 font-medium">Candidate</th>
                      <th className="px-4 font-medium">Total</th>
                      <th className="px-4 font-medium">Why (every point)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {slateScores.rows.map(({ asset, total, parts, finished }) => (
                      <tr key={asset.id} className="border-b border-[#1E1E1E] align-top last:border-0">
                        <td className="px-4 py-3">
                          <span className="font-medium text-white">{asset.title}</span>
                          {slateScores.predicted?.id === asset.id && (
                            <span className="ml-2 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
                              Predicted hero
                            </span>
                          )}
                          {finished && (
                            <span className="ml-2 rounded bg-[#222222] px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-[#777777]">
                              Finished
                            </span>
                          )}
                        </td>
                        <td className="tnum px-4 py-3 font-semibold text-white">{total}</td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap gap-1.5">
                            {parts.length === 0 && <span className="text-xs text-[#666666]">no signals</span>}
                            {parts.map((p, i) => (
                              <span
                                key={i}
                                title={p.label}
                                className={`tnum rounded-[6px] border px-1.5 py-0.5 text-[11px] ${
                                  p.points >= 0
                                    ? "border-[#2A2A2A] bg-[#1E1E1E] text-[#B0B0B0]"
                                    : "border-rose-500/30 bg-rose-500/10 text-rose-300"
                                }`}
                              >
                                {p.points > 0 ? `+${p.points}` : p.points} {p.key}
                              </span>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </Section>

      {/* Acquisition Radar v2 — exploration dataset, not a recommender */}
      <Section
        title="Acquisition Radar v2"
        desc="Viewer votes explore what to stock — decades, genres, hidden gems. Scores decide acquisitions; nothing here recommends to viewers."
      >
        {pool?.diversity &&
          (Object.keys(pool.diversity.decades).length > 0 ||
            Object.keys(pool.diversity.genres).length > 0) && (
            <div className="mb-4 rounded-[10px] border border-[#282828] bg-[#1A1A1A] p-3.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#777777]">
                Exploration coverage · embedded pool
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {Object.entries(pool.diversity.decades)
                  .sort(([a], [b]) => (a < b ? -1 : 1))
                  .map(([decade, n]) => (
                    <span
                      key={decade}
                      className="tnum rounded-[6px] border border-[#2A2A2A] bg-[#1E1E1E] px-1.5 py-0.5 text-[11px] text-[#B0B0B0]"
                    >
                      {decade} · {n}
                    </span>
                  ))}
                {Object.entries(pool.diversity.genres)
                  .sort(([, a], [, b]) => b - a)
                  .slice(0, 8)
                  .map(([genre, n]) => (
                    <span
                      key={genre}
                      className="rounded-[6px] border border-[#2A2A2A] bg-[#1E1E1E] px-1.5 py-0.5 text-[11px] text-[#B0B0B0]"
                    >
                      {genre} · {n}
                    </span>
                  ))}
              </div>
            </div>
          )}
        {/* Model controls: votes save instantly in Tuner; embeddings run ONLY here, on demand. */}
        <div className="mb-4 rounded-[10px] border border-[#282828] bg-[#1A1A1A] p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <p className="mr-auto flex items-center gap-1 font-sans text-[12px] text-[#A8A8A8]">
              {pool ? (
                <>
                  <AnimatedNumber value={pool.embedded} />/<AnimatedNumber value={pool.total} />
                  <span>ranked · model {pool.model_loaded ? "IN RAM" : "unloaded"}</span>
                </>
              ) : (
                "Pool status…"
              )}
            </p>
            <button
              type="button"
              onClick={() => void runEmbeddings()}
              disabled={embedRunning || !pendingRadarV2 || pendingRadarV2.length === 0}
              title={
                pendingRadarV2 && pendingRadarV2.length === 0
                  ? "Nothing waiting to rank — button stays off so the model never loads for no reason"
                  : "Rank every waiting title, top to bottom of the list"
              }
              className="flex h-8 items-center gap-1 rounded-[8px] bg-white px-3 text-[12px] font-semibold text-black transition-opacity disabled:opacity-40"
            >
              {embedRunning && jobProgress ? (
                <>
                  Embedding <AnimatedNumber value={jobProgress.done + jobProgress.failed} />
                  /<AnimatedNumber value={jobProgress.total} />
                </>
              ) : (
                "Run embeddings"
              )}
            </button>
            <button
              type="button"
              onClick={() => void killModel()}
              className="h-8 rounded-[8px] border border-red-500/40 bg-red-500/10 px-3 text-[12px] font-semibold text-red-300 transition-colors hover:bg-red-500/20"
            >
              Kill model
            </button>
            <button
              type="button"
              onClick={() => setClearOpen(true)}
              className="h-8 rounded-[8px] border border-[#333333] bg-[#1A1A1A] px-3 text-[12px] font-medium text-[#A8A8A8] transition-colors hover:text-white disabled:opacity-40"
              disabled={!rankedRadarV2 || rankedRadarV2.length === 0}
            >
              Clear…
            </button>
          </div>
          {embedMsg && <p className="tnum mt-2 font-sans text-[11px] text-[#888888]">{embedMsg}</p>}
          {(embedRunning || jobProgress) && (
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[#242424]">
              <motion.div
                className="h-full rounded-full bg-emerald-500/80"
                initial={false}
                animate={{
                  width: `${
                    jobProgress && jobProgress.total > 0
                      ? Math.round(
                          ((jobProgress.done + jobProgress.failed) / jobProgress.total) * 100,
                        )
                      : 0
                  }%`,
                }}
                transition={{ duration: 0.5, ease: "easeOut" }}
              />
            </div>
          )}
        </div>
        <AnimatePresence initial={false}>
          {reevalNote && (
            <motion.p
              key="reeval"
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
              className="mb-4 rounded-[10px] border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 font-sans text-[12px] font-medium text-emerald-300"
              aria-live="polite"
            >
              {reevalNote}
            </motion.p>
          )}
        </AnimatePresence>
        {acquiredCount > 0 && (
          <p className="mb-4 font-sans text-[12px] text-[#888888]">
            {acquiredCount} voted {acquiredCount === 1 ? "title" : "titles"} already in the catalog — kept
            out of the grid.
          </p>
        )}
        <TunerClearModal
          open={clearOpen}
          onClose={() => setClearOpen(false)}
          ranked={(rankedRadarV2 ?? []).map(({ row }) => ({ tmdb_id: row.tmdb_id, title: row.title }))}
          onCleared={() => {
            // Backend vectors changed → re-derive everything. Convex votes
            // are live (useQuery) and untouched by clears, so Pending
            // repopulates from the same demand signal on refresh.
            void refreshPool();
            void runRadarV2();
          }}
        />
        <div className="mb-4 inline-flex h-10 items-center gap-1 rounded-[12px] border border-[#2C2C2C] bg-[#121212] p-1 shadow-sm">
          {(
            [
              ["pending", "Pending"],
              ["ranked", "Ranked"],
            ] as const
          ).map(([id, label]) => {
            const active = radarTab === id;
            const count = id === "ranked" ? (rankedRadarV2?.length ?? null) : (pendingRadarV2?.length ?? null);
            return (
              <button
                key={id}
                type="button"
                onClick={() => setRadarTab(id)}
                className={`flex h-full items-center justify-center gap-1.5 rounded-[8px] px-3.5 font-sans text-xs transition-all duration-150 ${
                  active
                    ? "bg-[#282828] font-semibold text-white shadow-sm"
                    : "font-medium text-[#888888] hover:bg-white/[0.04] hover:text-white"
                }`}
              >
                <span>{label}</span>
                {count !== null && (
                  <span className="tnum rounded-[4px] bg-white/10 px-1.5 py-0.5 text-[10px] text-white/80">
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        {radarTab === "ranked" && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {(
            [
              ["demand", "Net likes"],
              ["wilson", "Confidence"],
              ["affinity", "Taste match"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setRadarSort(key)}
              className={`h-8 rounded-[8px] border px-3 text-[12px] font-medium transition-colors ${
                radarSort === key
                  ? "border-white/40 bg-white text-black"
                  : "border-[#333333] bg-[#1A1A1A] text-[#A8A8A8] hover:text-white"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        )}
        {radarLoading ? (
          <CandidateSkeletonGrid />
        ) : radarError ? (
          <p className="text-[13px] text-rose-300">Radar failed: {radarError}</p>
        ) : !tunerVotesAll ? (
          <p className="text-[13px] text-[#666666]">Loading tuner votes…</p>
        ) : !rankedRadarV2 || !pendingRadarV2 || (rankedRadarV2.length === 0 && pendingRadarV2.length === 0) ? (
          <p className="text-[13px] text-[#888888]">
            No Tuner votes yet — rate streaming titles in Hafflix Intelligence → Tuner to build acquisition demand.
          </p>
        ) : radarTab === "ranked" ? (
          visibleRankedV2.length === 0 ? (
            <p className="text-[13px] text-[#888888]">
              Nothing ranked yet — everything voted is waiting in Pending. Press Run embeddings above.
            </p>
          ) : (
            <div ref={listRef} className="scrollbar-none max-h-[560px] space-y-3 overflow-y-auto pr-1">
              <AnimatePresence initial={false} mode="popLayout">
                {visibleRankedV2.map(({ row, fit }) => (
                  <motion.div
                    key={row.tmdb_id}
                    layout
                    initial={{ opacity: 0, y: 8, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.98 }}
                    transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
                  >
                    <TunerRadarRowCard
                      row={row}
                      fit={fit}
                      posterUrl={(tunerVotesAll ?? []).find((v) => v.tmdbId === row.tmdb_id)?.posterUrl ?? null}
                      processing={embedRunning && jobCurrent === row.tmdb_id}
                    />
                  </motion.div>
                ))}
              </AnimatePresence>
            </div>
          )
        ) : justRankedV2.length + (pendingRadarV2?.length ?? 0) === 0 ? (
          <p className="text-[13px] text-[#888888]">
            Nothing waiting — every voted title is ranked. New votes land here until the next embed run.
          </p>
        ) : (
          <div ref={listRef} className="scrollbar-none max-h-[560px] space-y-3 overflow-y-auto pr-1">
            <AnimatePresence initial={false} mode="popLayout">
              {justRankedV2.map(({ row, fit }) => (
                <motion.div
                  key={row.tmdb_id}
                  layout
                  initial={{ opacity: 0, y: 8, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
                >
                  <TunerRadarRowCard
                    row={row}
                    fit={fit}
                    posterUrl={(tunerVotesAll ?? []).find((v) => v.tmdbId === row.tmdb_id)?.posterUrl ?? null}
                    processing={embedRunning && jobCurrent === row.tmdb_id}
                    fresh
                  />
                </motion.div>
              ))}
              {(pendingRadarV2 ?? []).map(({ row, fit }) => (
                <motion.div
                  key={row.tmdb_id}
                  layout
                  initial={{ opacity: 0, y: 8, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
                >
                  <TunerRadarRowCard
                    row={row}
                    fit={fit}
                    posterUrl={(tunerVotesAll ?? []).find((v) => v.tmdbId === row.tmdb_id)?.posterUrl ?? null}
                    processing={embedRunning && jobCurrent === row.tmdb_id}
                  />
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        )}
      </Section>
    </div>
  );
}
