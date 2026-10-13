"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useAuth } from "@/components/auth/AuthProvider";
import { apiFetch } from "@/lib/api-client";
import { SkeletonTable } from "@/components/primitives/Skeleton";
import { Dropdown } from "@/components/primitives/Dropdown";
import { renderChipIcon } from "@/lib/chip-icons";
import {
  scoreAcquisitionCandidate,
  type AcquisitionCandidate,
  type GenreDemand,
} from "@/lib/acquisition";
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

function CandidateCard({
  candidate: c,
  fit,
}: {
  candidate: AcquisitionCandidate;
  fit: { score: number; reasons: string[]; excluded: boolean };
}) {
  return (
    <div
      className={`rounded-[12px] border bg-[#181818] p-3 ${
        fit.excluded ? "border-[#2A2A2A] opacity-60" : "border-[#2A2A2A]"
      }`}
    >
      <div className="flex gap-3">
        {c.poster_preview_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={c.poster_preview_url}
            alt={`${c.title} poster`}
            loading="lazy"
            className="aspect-[2/3] w-16 shrink-0 rounded-[8px] border border-[#2A2A2A] object-cover"
          />
        ) : (
          <div className="flex aspect-[2/3] w-16 shrink-0 items-center justify-center rounded-[8px] border border-[#2A2A2A] bg-[#222222] text-[10px] text-[#777777]">
            No art
          </div>
        )}
        <div className="min-w-0">
          <p className="truncate text-[13px] font-semibold text-white" title={c.title}>
            {c.title}
          </p>
          <p className="tnum text-xs text-[#888888]">
            {c.release_year ?? "—"}
            {c.vote_average > 0 && ` · ★ ${c.vote_average.toFixed(1)}`}
          </p>
          <p className="tnum mt-1 text-sm font-bold text-emerald-300">
            {fit.excluded ? "In catalog" : `Fit ${fit.score}`}
          </p>
        </div>
      </div>
      <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-[#A8A8A8]">{c.overview || "No synopsis."}</p>
      <p className="mt-1 truncate text-[11px] text-[#777777]">
        {(c.genres ?? []).join(" · ")}
        {Array.isArray(c.directors) && c.directors.length > 0 ? ` — ${c.directors.join(", ")}` : ""}
      </p>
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
      {!fit.excluded && (
        <p className="mt-2 text-[11px] text-[#666666]">Add it via Admin → Ingest → TMDB import.</p>
      )}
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

function StatTile({ label, value, sub }: { label: string; value: string; sub?: string }) {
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

  // ── Acquisition gaps (structural, global) ──
  const gaps = useMemo(() => {
    const shelfCount = new Map<string, number>();
    const shelfGenres = new Map<string, Set<string>>();
    const genreCount = new Map<string, number>();
    for (const a of library) {
      const shelf = (a.thematicRails?.[0] ?? a.thematic_rails?.[0] ?? "").trim();
      if (shelf) {
        shelfCount.set(shelf, (shelfCount.get(shelf) ?? 0) + 1);
        const set = shelfGenres.get(shelf) ?? new Set<string>();
        for (const g of a.genres ?? []) if (g.trim()) set.add(g.trim());
        shelfGenres.set(shelf, set);
      }
      for (const g of a.genres ?? []) {
        const key = g.trim();
        if (key) genreCount.set(key, (genreCount.get(key) ?? 0) + 1);
      }
    }
    const lonely = [...shelfCount.entries()].filter(([, n]) => n <= 1).map(([shelf]) => ({
      shelf,
      genres: [...(shelfGenres.get(shelf) ?? [])],
    }));
    const thinPairs = [...genreCount.entries()].filter(([, n]) => n <= 1);
    const thinGenres = new Set(thinPairs.map(([g]) => g.toLowerCase()));
    return { lonely, thinGenres, thinDisplay: thinPairs.map(([g]) => g) };
  }, [library]);

  // ── Global demand by genre (whole audience: completions + watchlist adds) ──
  const demandByGenre = useMemo(() => {
    const map = new Map<string, GenreDemand>();
    const titleGenres = new Map<string, string[]>();
    for (const a of library) titleGenres.set(a.id, (a.genres ?? []).map((g) => g.trim()).filter(Boolean));
    const add = (genre: string, completions: number, queued: number) => {
      const key = genre.toLowerCase();
      const e = map.get(key) ?? { genre, completions: 0, queued: 0 };
      e.completions += completions;
      e.queued += queued;
      map.set(key, e);
    };
    for (const t of overview?.topTitles ?? []) {
      const genres = titleGenres.get(t.assetId) ?? [];
      for (const g of genres) add(g, t.completions, t.queued);
    }
    return map;
  }, [overview, library]);

  // ── Acquisition radar: driver-seeded opportunities (auto) + manual title search ──
  const [radarQuery, setRadarQuery] = useState("");
  const [radarYear, setRadarYear] = useState("");
  const [radarResults, setRadarResults] = useState<AcquisitionCandidate[] | null>(null);
  const [radarSearching, setRadarSearching] = useState(false);
  const [radarError, setRadarError] = useState<string | null>(null);
  const [oppResults, setOppResults] = useState<Array<AcquisitionCandidate & { drivers: Array<{ label: string; weight: number }> }> | null>(null);
  const [oppLoading, setOppLoading] = useState(false);
  const [oppError, setOppError] = useState<string | null>(null);
  const [oppScanned, setOppScanned] = useState(false);

  const runRadar = async (query: string, year?: string) => {
    const q = query.trim();
    if (!q || radarSearching) return;
    setRadarSearching(true);
    setRadarError(null);
    try {
      const params = new URLSearchParams({ query: q });
      const y = Number.parseInt(year ?? "", 10);
      if (Number.isFinite(y)) params.set("year", String(y));
      const rows = await apiFetch<AcquisitionCandidate[]>(
        `/api/v3/assets/search?${params.toString()}`,
        { cache: "no-store" },
        1,
        400,
        30_000,
      );
      setRadarResults(rows);
    } catch (e) {
      setRadarError(e instanceof Error ? e.message : "TMDB search failed");
      setRadarResults(null);
    } finally {
      setRadarSearching(false);
    }
  };

  // Driver-seeded opportunity scan: top completed/queued catalog titles plus
  // gap genres. One backend call fans out to recommendations + discovery.
  const runOpportunities = async () => {
    if (oppLoading) return;
    const seeds: string[] = [];
    for (const t of (overview?.topTitles ?? []).slice(0, 4)) {
      const weight = t.completions * 10 + t.queued * 5;
      if (weight <= 0) continue;
      seeds.push(`${t.assetId}:${weight}:Finished ${t.completions}x${t.queued ? ` · queued ${t.queued}x` : ""}: ${t.title}`);
    }
    const genreTerms = new Set<string>();
    for (const l of gaps.lonely) for (const g of l.genres) genreTerms.add(g);
    for (const g of gaps.thinDisplay) genreTerms.add(g);
    if (seeds.length === 0 && genreTerms.size === 0) return;
    setOppLoading(true);
    setOppError(null);
    try {
      const params = new URLSearchParams();
      for (const s of seeds) params.append("seed", s);
      for (const g of [...genreTerms].slice(0, 4)) params.append("genre", g);
      params.set("limit", "16");
      const rows = await apiFetch<
        Array<AcquisitionCandidate & { drivers: Array<{ label: string; weight: number }> }>
      >(`/api/v3/assets/opportunities?${params.toString()}`, { cache: "no-store" }, 1, 400, 60_000);
      setOppResults(rows);
    } catch (e) {
      setOppError(e instanceof Error ? e.message : "Opportunity scan failed");
      setOppResults(null);
    } finally {
      setOppLoading(false);
      setOppScanned(true);
    }
  };

  useEffect(() => {
    if (!oppScanned && !oppLoading && movies && overview) {
      void runOpportunities();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [oppScanned, movies, overview]);

  const lonelyShelves = gaps.lonely.map((l) => ({ shelf: l.shelf, genres: l.genres }));
  const rankedRadar = useMemo(() => {
    if (!radarResults) return null;
    return radarResults
      .map((c) => ({
        candidate: c,
        drivers: [] as Array<{ label: string; weight: number }>,
        fit: scoreAcquisitionCandidate(c, demandByGenre, gaps.thinGenres, lonelyShelves),
      }))
      .sort((x, y) => y.fit.score - x.fit.score);
  }, [radarResults, demandByGenre, gaps]);
  const rankedOpp = useMemo(() => {
    if (!oppResults) return null;
    return oppResults
      .map((c) => ({
        candidate: c,
        drivers: c.drivers,
        fit: scoreAcquisitionCandidate(
          { ...c, directors: [], cast: [] },
          demandByGenre,
          gaps.thinGenres,
          lonelyShelves,
          new Date().getFullYear(),
          c.drivers,
        ),
      }))
      .sort((x, y) => y.fit.score - x.fit.score);
  }, [oppResults, demandByGenre, gaps]);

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
            sub={globalStats.dupes === 0 ? "catalog-unique ✓" : "needs re-roll"}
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

      {/* Global acquisition radar */}
      <Section
        title="Acquisition radar"
        desc="Global audience demand + structural gaps, ranked against live TMDB. Whole catalog, whole audience — never per-profile."
      >
        {/* Demand board */}
        <div className="mb-4 grid gap-3 md:grid-cols-3">
          <div className="rounded-[10px] border border-[#282828] bg-[#1A1A1A] p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#777777]">
              Genre demand · all profiles
            </p>
            {[...demandByGenre.values()].length === 0 ? (
              <p className="mt-2 text-[13px] text-[#888888]">No completions or watchlists yet.</p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {[...demandByGenre.values()]
                  .sort((a, b) => b.completions * 8 + b.queued * 5 - (a.completions * 8 + a.queued * 5))
                  .slice(0, 6)
                  .map((d) => (
                    <li key={d.genre} className="flex items-baseline justify-between gap-2 text-[13px]">
                      <span className="text-white">{d.genre}</span>
                      <span className="tnum text-xs text-[#888888]">
                        {d.completions} done · {d.queued} queued
                      </span>
                    </li>
                  ))}
              </ul>
            )}
          </div>
          <div className="rounded-[10px] border border-[#282828] bg-[#1A1A1A] p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#777777]">Lonely shelves</p>
            {gaps.lonely.length === 0 ? (
              <p className="mt-2 text-[13px] text-[#888888]">Every shelf holds 2+ titles.</p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {gaps.lonely.map((l) => (
                  <li key={l.shelf} className="text-[13px] text-white">
                    {l.shelf}
                    <span className="block text-xs text-[#888888]">kin: {l.genres.join(", ") || "—"}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="rounded-[10px] border border-[#282828] bg-[#1A1A1A] p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#777777]">Totals</p>
            <p className="tnum mt-2 text-[13px] text-white">
              {overview?.watchTotals.completed ?? "—"} completions ·{" "}
              {overview?.watchTotals.queued ?? "—"} queued
            </p>
            <p className="mt-1 text-xs text-[#888888]">
              {(overview?.topTitles ?? []).slice(0, 3).map((t) => t.title).join(" · ") || "No watch data yet."}
            </p>
          </div>
        </div>

        {/* Opportunities: driver-seeded, auto-scanned */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <p className="font-sans text-[13px] font-semibold text-white">
            Opportunities
            <span className="ml-2 font-normal text-[#777777]">
              Seeded by what viewers actually finished + gap genres — recommendations
              for your titles, proven titles per gap. No typing needed.
            </span>
          </p>
          <button
            type="button"
            onClick={() => void runOpportunities()}
            disabled={oppLoading}
            className="h-9 rounded-[10px] border border-[#333333] bg-[#1A1A1A] px-4 text-[13px] font-medium text-white transition-colors hover:border-[#555555] disabled:opacity-40"
          >
            {oppLoading ? "Scanning TMDB…" : rankedOpp ? "Rescan" : "Scan"}
          </button>
        </div>
        {oppLoading ? (
          <CandidateSkeletonGrid />
        ) : oppError ? (
          <p className="text-[13px] text-rose-300">Opportunity scan failed: {oppError}</p>
        ) : rankedOpp && rankedOpp.length === 0 ? (
          <p className="text-[13px] text-[#888888]">No opportunities found.</p>
        ) : rankedOpp ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {rankedOpp.map(({ candidate: c, fit }) => (
              <CandidateCard key={c.tmdb_id} candidate={c} fit={fit} />
            ))}
          </div>
        ) : (
          <p className="text-[13px] text-[#666666] italic">Scanning TMDB for what your audience would love next…</p>
        )}

        {/* Manual title search */}
        <p className="mb-2 mt-6 font-sans text-[13px] font-semibold text-white">
          Search by title
          <span className="ml-2 font-normal text-[#777777]">For a specific film you have in mind — ranked by the same fit.</span>
        </p>
        <form
          className="mb-4 flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            void runRadar(radarQuery, radarYear);
          }}
        >
          <input
            type="text"
            value={radarQuery}
            onChange={(e) => setRadarQuery(e.target.value)}
            placeholder="Movie title, e.g. Dune"
            className="h-10 flex-1 rounded-[10px] border border-[#2A2A2A] bg-[#0E0E0E] px-3.5 text-[13px] text-white placeholder-[#555555] focus:border-white/40 focus:outline-none"
          />
          <input
            type="text"
            inputMode="numeric"
            value={radarYear}
            onChange={(e) => setRadarYear(e.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
            placeholder="Year"
            className="h-10 w-24 rounded-[10px] border border-[#2A2A2A] bg-[#0E0E0E] px-3.5 text-[13px] text-white placeholder-[#555555] focus:border-white/40 focus:outline-none"
          />
          <button
            type="submit"
            disabled={radarSearching || !radarQuery.trim()}
            className="h-10 rounded-[10px] bg-white px-5 text-[13px] font-semibold text-black transition-opacity disabled:opacity-40"
          >
            {radarSearching ? "Ranking…" : "Rank fit"}
          </button>
        </form>

        {/* Manual results */}
        {radarSearching ? (
          <CandidateSkeletonGrid />
        ) : radarError ? (
          <p className="text-[13px] text-rose-300">TMDB search failed: {radarError}</p>
        ) : rankedRadar && rankedRadar.length === 0 ? (
          <p className="text-[13px] text-[#888888]">No TMDB matches.</p>
        ) : rankedRadar ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {rankedRadar.map(({ candidate: c, fit }) => (
              <CandidateCard key={c.tmdb_id} candidate={c} fit={fit} />
            ))}
          </div>
        ) : null}
      </Section>
    </div>
  );
}
