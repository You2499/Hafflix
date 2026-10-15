"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AnimatePresence,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
  type Variants,
} from "framer-motion";
import { useMutation, useQuery } from "convex/react";
import { ExternalLink, Star, ThumbsDown, ThumbsUp } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { getViewerId } from "@/core/playback/watchState";
import { apiFetch } from "@/lib/api-client";
import { AnimatedDigit } from "@/components/player/PostCreditStingerPill";

interface TunerProvider {
  provider_id?: number;
  provider_name?: string;
  logo_preview_url?: string | null;
}

interface TunerWatch {
  region: string;
  link?: string | null;
  flatrate: TunerProvider[];
  rent: TunerProvider[];
  buy: TunerProvider[];
  free?: TunerProvider[];
  ads?: TunerProvider[];
}

/** Lightweight feed card (blended TMDB lists — no availability filter). */
export interface TunerCard {
  tmdb_id: number;
  title: string;
  release_year: number | null;
  overview: string;
  genres: string[];
  vote_average: number;
  vote_count: number;
  poster_preview_url: string | null;
  backdrop_preview_url: string | null;
  tmdb_url: string;
  sources: string[];
}

/** Lazy enrichment for the top few cards (IMDb, runtime, where-to-watch). */
interface TunerDetails {
  tmdb_id: number;
  imdb_url: string | null;
  runtime_min: number | null;
  tagline: string;
  watch: TunerWatch;
}

type VoteDir = "like" | "not";

const MAX_PAGE = 500; // TMDB list cap — effectively endless
const REFILL_BELOW = 10; // prefetch next page when this few cards remain
const PREFETCH_DETAILS = 3;
const COMMIT_DISTANCE = 100; // px
const FLICK_VELOCITY = 500; // px/s (framer info.velocity units)

// House motion tokens (PostCreditStingerPill / ProcessingWarningBanner).
const EASE_OUT_QUINT: [number, number, number, number] = [0.22, 1, 0.36, 1];
const EASE_ENTER: [number, number, number, number] = [0.16, 1, 0.3, 1];
const DUR = 0.28;

const topCardVariants: Variants = {
  // Enters from the first under-card's resting pose so promotion is seamless.
  initial: { y: 10, scale: 0.95, opacity: 0.6 },
  animate: {
    y: 0,
    scale: 1,
    opacity: 1,
    transition: { duration: DUR, ease: EASE_ENTER },
  },
  exit: (dir: VoteDir | null) => ({
    x: dir === "like" ? 380 : -380,
    rotate: dir === "like" ? 14 : -14,
    opacity: 0,
    zIndex: 30,
    transition: { duration: DUR, ease: EASE_OUT_QUINT },
  }),
};

const reducedVariants: Variants = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { duration: 0.15 } },
  exit: { opacity: 0, transition: { duration: 0.15 } },
};

/** Credit Pill digit flip, reused verbatim for Tuner counters. */
function FlipNumber({ value }: { value: number }) {
  const chars = String(Math.max(0, value)).split("");
  return (
    <span className="inline-flex items-center tnum">
      {chars.map((c, i) => (
        <AnimatedDigit key={`${chars.length}-${i}`} char={c} order={chars.length - 1 - i} />
      ))}
    </span>
  );
}

function ProviderLogos({ providers }: { providers: TunerProvider[] }) {
  // One badge per service: the same provider often appears in several
  // monetization lists (flatrate + ads + free) — dedupe or keys collide.
  const seen = new Set<number | string>();
  const visible = (providers ?? [])
    .filter((p) => p.logo_preview_url)
    .filter((p) => {
      const id = p.provider_id ?? p.provider_name ?? "";
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .slice(0, 5);
  if (visible.length === 0) return null;
  return (
    <span className="flex items-center -space-x-1.5" aria-hidden="true">
      {visible.map((p) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={`${p.provider_id}-${p.provider_name}`}
          src={p.logo_preview_url as string}
          alt=""
          loading="lazy"
          draggable={false}
          className="h-5 w-5 rounded-[5px] object-cover ring-1 ring-black/60"
        />
      ))}
    </span>
  );
}

function whereToWatchLabel(watch: TunerWatch | undefined): string | null {
  if (!watch) return null;
  const pick = (list: TunerProvider[] | undefined) =>
    (list ?? []).map((p) => p.provider_name).filter(Boolean) as string[];
  const streams = [...pick(watch.flatrate), ...pick(watch.free), ...pick(watch.ads)];
  if (streams.length > 0) {
    return `On ${streams.slice(0, 2).join(", ")}${streams.length > 2 ? ` +${streams.length - 2}` : ""}`;
  }
  if (pick(watch.rent).length + pick(watch.buy).length > 0) return "Rent or buy";
  return null;
}

function TopTunerCard({
  card,
  details,
  onCommit,
}: {
  card: TunerCard;
  details: TunerDetails | undefined;
  onCommit: (dir: VoteDir) => void;
}) {
  const reduced = useReducedMotion() ?? false;
  const x = useMotionValue(0);
  const rotate = useTransform(x, [-160, 0, 160], [-14, 0, 14]);
  const likeOpacity = useTransform(x, [40, 120], [0, 1]);
  const nopeOpacity = useTransform(x, [-120, -40], [1, 0]);

  const watch = details?.watch;
  const logos = [...(watch?.flatrate ?? []), ...(watch?.free ?? []), ...(watch?.ads ?? [])];
  const availability = whereToWatchLabel(watch);
  // Runtime slot reserves width while details load (invisible placeholder,
  // tabular numerals) so the late arrival never reflows the title.
  const runtimeLabel = details?.runtime_min ? `${details.runtime_min}m` : null;
  const metaBits: React.ReactNode[] = [];
  if (card.release_year) metaBits.push(<span key="y">{card.release_year}</span>);
  metaBits.push(
    <span key="r" className={runtimeLabel === null ? "invisible" : undefined}>
      {runtimeLabel ?? "100m"}
    </span>,
  );
  if (card.vote_average > 0) {
    metaBits.push(
      <span key="v" className="inline-flex items-center gap-0.5">
        <Star className="h-3 w-3" aria-hidden="true" /> {card.vote_average.toFixed(1)}
      </span>,
    );
  }

  return (
    <motion.div
      className="relative z-20 w-full cursor-grab touch-pan-y active:cursor-grabbing"
      style={reduced ? undefined : { x, rotate }}
      variants={reduced ? reducedVariants : topCardVariants}
      initial="initial"
      animate="animate"
      exit="exit"
      drag={reduced ? false : "x"}
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={0.6}
      // Calm constraint snap-back: house tween dialect, never the default
      // bouncy spring. Rotation alone carries the gesture.
      dragTransition={reduced ? undefined : { bounceStiffness: 500, bounceDamping: 45 }}
      onDragEnd={(_, info) => {
        const committed =
          Math.abs(info.offset.x) > COMMIT_DISTANCE ||
          Math.abs(info.velocity.x) > FLICK_VELOCITY;
        if (!committed) return;
        onCommit((info.offset.x || info.velocity.x) > 0 ? "like" : "not");
      }}
      aria-label={`${card.title} — drag or use Like / Not for Me buttons`}
    >
      <div className="flex flex-col overflow-hidden rounded-[12px] border border-[#333333] bg-[#141414]/95 shadow-[0_8px_32px_rgba(0,0,0,0.75)] backdrop-blur-md transition-colors duration-150 ease-out hover:border-white/30">
        <div className="relative aspect-[16/9] w-full shrink-0 overflow-hidden bg-[#0E0E0E]">
          {card.backdrop_preview_url || card.poster_preview_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={card.backdrop_preview_url ?? card.poster_preview_url}
              src={(card.backdrop_preview_url ?? card.poster_preview_url) as string}
              alt=""
              draggable={false}
              decoding="async"
              className="hx-content-in pointer-events-none h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-[11px] text-[#666666]">
              No art
            </div>
          )}
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#141414] via-transparent to-transparent" />
          {(card.sources ?? []).length > 0 && (
            <div className="pointer-events-none absolute bottom-2 left-3 flex flex-wrap gap-1">
              {card.sources.slice(0, 3).map((s) => (
                <span
                  key={s}
                  className="rounded-[5px] bg-black/60 px-1.5 py-0.5 font-sans text-[10px] font-semibold uppercase tracking-wide text-white/85 ring-1 ring-white/10 backdrop-blur-sm"
                >
                  {s}
                </span>
              ))}
            </div>
          )}
          {!reduced && (
            <>
              <motion.span
                aria-hidden="true"
                style={{ opacity: likeOpacity }}
                className="pointer-events-none absolute left-3 top-3 inline-flex -rotate-[8deg] items-center gap-1 rounded-[6px] border-2 border-emerald-400 bg-black/40 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-emerald-300"
              >
                <ThumbsUp className="h-3 w-3" /> Like
              </motion.span>
              <motion.span
                aria-hidden="true"
                style={{ opacity: nopeOpacity }}
                className="pointer-events-none absolute right-3 top-3 inline-flex rotate-[8deg] items-center gap-1 rounded-[6px] border-2 border-rose-400 bg-black/40 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-rose-300"
              >
                <ThumbsDown className="h-3 w-3" /> Not for me
              </motion.span>
            </>
          )}
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-2 p-5">
          <div className="flex items-start justify-between gap-2">
            <h4 className="min-w-0 flex-1 break-words font-sans text-base font-semibold leading-snug text-white">
              {card.title}
            </h4>
            <span className="tnum shrink-0 pt-0.5 font-sans text-xs text-[#888888]">
              {metaBits.length > 0 ? (
                <>
                  {metaBits.map((bit, i) => (
                    <span key={i}>
                      {i > 0 && " · "}
                      {bit}
                    </span>
                  ))}
                </>
              ) : (
                "—"
              )}
            </span>
          </div>
          {(card.genres ?? []).length > 0 && (
            <p className="break-words font-sans text-[11px] leading-snug text-[#777777]">
              {(card.genres ?? []).join(" · ")}
            </p>
          )}
          <p className="break-words font-sans text-[13px] leading-relaxed text-[#A8A8A8]">
            {card.overview || details?.tagline || "No synopsis."}
          </p>

          <div className="mt-auto flex min-h-[20px] flex-wrap items-center gap-2 pt-2">
            <ProviderLogos providers={logos} />
            {availability && (
              <span className="min-w-0 truncate font-sans text-[11px] text-[#888888]">{availability}</span>
            )}
            <span className="ml-auto flex items-center gap-3">
              {details?.imdb_url ? (
                <a
                  href={details.imdb_url}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  onPointerDown={(e) => e.stopPropagation()}
                  className="font-sans text-[11px] font-medium text-[#A8A8A8] hover:text-white"
                >
                  IMDb
                </a>
              ) : (
                // Invisible slot: the late IMDb arrival must never shove
                // the Where-to-watch link sideways.
                <span aria-hidden="true" className="invisible font-sans text-[11px] font-medium">
                  IMDb
                </span>
              )}
              <a
                href={watch?.link ?? card.tmdb_url}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-1 font-sans text-[11px] font-medium text-sky-300 hover:text-sky-200"
              >
                {watch?.link ? "Where to watch" : "TMDB"}
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </span>
          </div>
        </div>
      </div>
    </motion.div>
  );
}

export function TunerSection({ onAdvance }: { onAdvance?: () => void } = {}) {
  const [viewerId, setViewerId] = useState<string | null>(null);
  // Accumulated feed across pages, deduped by tmdb_id.
  const [cards, setCards] = useState<TunerCard[]>([]);
  const [nextPage, setNextPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<Map<number, TunerDetails>>(() => new Map());
  // Locally-committed votes hide the card instantly (before the Convex
  // round-trip) without an index that would double-advance.
  const [sessionVotes, setSessionVotes] = useState<Map<number, VoteDir>>(() => new Map());
  const [exitDir, setExitDir] = useState<VoteDir | null>(null);
  const inflightPage = useRef(false);
  const inflightDetails = useRef<Set<number>>(new Set());
  // Double-tap guard: a second commit on the same card before state settles
  // would toggle the Convex vote back off (record flips same-signal taps).
  const committingRef = useRef<number | null>(null);

  useEffect(() => {
    setViewerId(getViewerId());
  }, []);

  const votes = useQuery(
    api.tuner.listByUser,
    viewerId ? { userId: viewerId } : "skip",
  );
  const recordVote = useMutation(api.tuner.record);

  const loadPage = useCallback(async (page: number) => {
    if (inflightPage.current || page > MAX_PAGE) return;
    inflightPage.current = true;
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<TunerCard[]>(
        `/api/v3/assets/tuner/cards?page=${page}`,
        {},
        1,
        250,
        30_000,
      );
      const list = Array.isArray(data) ? data : [];
      setCards((prev) => {
        const seen = new Set(prev.map((c) => c.tmdb_id));
        return [...prev, ...list.filter((c) => !seen.has(c.tmdb_id))];
      });
      setNextPage(page + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Tuner feed failed");
    } finally {
      inflightPage.current = false;
      setLoading(false);
    }
  }, []);

  const votedIds = useMemo(() => {
    const set = new Set<number>();
    for (const v of votes ?? []) set.add(v.tmdbId);
    for (const id of sessionVotes.keys()) set.add(id);
    return set;
  }, [votes, sessionVotes]);

  const votesReady = viewerId !== null && votes !== undefined;
  // Contested lane: titles the whole audience splits on (likes AND passes)
  // jump this viewer's queue so the next vote resolves the disagreement
  // fastest. Ordering only — never a score. Own votes always excluded.
  const summary = useQuery(api.tuner.summary);
  const contestedIds = useMemo(() => {
    if (!summary) return [];
    return summary
      .filter((s) => s.likes > 0 && s.nots > 0 && s.likes + s.nots >= 2)
      .sort((a, b) => b.likes + b.nots - (a.likes + a.nots))
      .slice(0, 8)
      .map((s) => s.tmdbId);
  }, [summary]);
  // Rocchio rank order from the isolated pool (tmdb_id -> position). Feed
  // order is the cold-start / fallback — never a hardcoded score.
  const [rankOrder, setRankOrder] = useState<Map<number, number>>(() => new Map());
  useEffect(() => {
    if (!votesReady) return;
    const liked: number[] = [];
    const disliked: number[] = [];
    for (const v of votes ?? []) {
      if (v.signal === "like") liked.push(v.tmdbId);
      else disliked.push(v.tmdbId);
    }
    for (const [id, s] of sessionVotes) {
      if (s === "like") liked.push(id);
      else disliked.push(id);
    }
    if (liked.length + disliked.length === 0) {
      setRankOrder(new Map());
      return;
    }
    const exclude = [...votedIds];
    const priority = contestedIds.filter((id) => !votedIds.has(id));
    let cancelled = false;
    const t = setTimeout(() => {
      apiFetch<{ ranked: Array<{ tmdb_id: number; score: number; mode: string }> }>(
        "/api/v3/assets/tuner/rank",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ liked, disliked, exclude, limit: 48, region: "US", priority }),
        },
        1,
        250,
        30_000,
      )
        .then((res) => {
          if (cancelled) return;
          const order = new Map<number, number>();
          (res.ranked ?? []).forEach((r, i) => {
            order.set(r.tmdb_id, i);
          });
          setRankOrder(order);
        })
        .catch(() => {});
    }, 600);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [votes, sessionVotes, votedIds, votesReady, contestedIds]);
  // Pinned visible top: rank reorder must never swap the card the viewer
  // is looking at mid-read. The pin holds position 0 until voted away.
  const [pinnedTopId, setPinnedTopId] = useState<number | null>(null);
  const deck = useMemo(() => {
    if (!votesReady) return [];
    const fresh = cards.filter((c) => !votedIds.has(c.tmdb_id));
    if (rankOrder.size !== 0) {
      fresh.sort((a, b) => {
        const ai = rankOrder.get(a.tmdb_id);
        const bi = rankOrder.get(b.tmdb_id);
        if (ai === undefined && bi === undefined) return 0;
        if (ai === undefined) return 1;
        if (bi === undefined) return -1;
        return ai - bi;
      });
    }
    if (pinnedTopId !== null) {
      const idx = fresh.findIndex((c) => c.tmdb_id === pinnedTopId);
      if (idx > 0) {
        const [pinned] = fresh.splice(idx, 1);
        fresh.unshift(pinned);
      }
    }
    return fresh;
  }, [cards, votedIds, votesReady, rankOrder, pinnedTopId]);
  // Pin the visible top; unpin on vote (commit clears first, then re-pin).
  // Re-pin only when the pinned card left the deck without a local commit
  // (e.g. a vote echoed from another tab) so the pin can never go stale.
  useEffect(() => {
    const first = deck[0]?.tmdb_id ?? null;
    if (first === null) {
      if (pinnedTopId !== null) setPinnedTopId(null);
    } else if (pinnedTopId === null || !deck.some((c) => c.tmdb_id === pinnedTopId)) {
      setPinnedTopId(first);
    }
  }, [deck, pinnedTopId]);
  const top = deck[0] ?? null;
  const under = deck.slice(1, 3);
  const exhausted = nextPage > MAX_PAGE;

  // Endless feed: keep a runway of unvoted cards ahead of the user.
  useEffect(() => {
    if (!votesReady || loading || error || exhausted) return;
    if (deck.length >= REFILL_BELOW) return;
    void loadPage(nextPage);
  }, [deck.length, error, exhausted, loadPage, loading, nextPage, votesReady]);

  // Lazy enrichment for the top few cards.
  useEffect(() => {
    for (const card of deck.slice(0, PREFETCH_DETAILS)) {
      const id = card.tmdb_id;
      if (details.has(id) || inflightDetails.current.has(id)) continue;
      inflightDetails.current.add(id);
      apiFetch<TunerDetails>(`/api/v3/assets/tuner/details/${id}`, {}, 1, 250, 15_000)
        .then((d) => {
          setDetails((prev) => {
            const next = new Map(prev);
            next.set(id, d);
            return next;
          });
        })
        .catch(() => {})
        .finally(() => inflightDetails.current.delete(id));
    }
  }, [deck, details]);

  const commit = useCallback(
    (dir: VoteDir) => {
      const card = deck[0];
      if (!card || committingRef.current === card.tmdb_id) return;
      committingRef.current = card.tmdb_id;
      setExitDir(dir);
      setPinnedTopId(null);
      // Next card starts at the top — the actions never move, the content does.
      onAdvance?.();
      setSessionVotes((prev) => {
        const next = new Map(prev);
        next.set(card.tmdb_id, dir);
        return next;
      });
      if (!viewerId) return;
      if (!viewerId) {
        committingRef.current = null;
        return;
      }
      void recordVote({
        userId: viewerId,
        tmdbId: card.tmdb_id,
        title: card.title,
        posterUrl: card.poster_preview_url ?? undefined,
        signal: dir,
      })
        .catch(() => {
          // Roll back so the card returns if the write failed.
          setSessionVotes((prev) => {
            const next = new Map(prev);
            next.delete(card.tmdb_id);
            return next;
          });
        })
        .finally(() => {
          committingRef.current = null;
        });
    },
    [deck, recordVote, viewerId, onAdvance],
  );

  // Totals: persisted votes, plus any session votes Convex hasn't echoed yet.
  const { likes, nots } = useMemo(() => {
    const merged = new Map<number, string>();
    for (const v of votes ?? []) merged.set(v.tmdbId, v.signal);
    for (const [id, s] of sessionVotes) if (!merged.has(id)) merged.set(id, s);
    let l = 0;
    let n = 0;
    for (const s of merged.values()) {
      if (s === "like") l += 1;
      else n += 1;
    }
    return { likes: l, nots: n };
  }, [votes, sessionVotes]);

  const caughtUp = !top && exhausted && !loading;
  const showError = !top && !!error;
  const showSkeleton = !top && !showError && !caughtUp;

  return (
    <div>
      <div className="mb-2.5 flex items-baseline justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-[#777777]">
          Tuner <span className="ml-1 rounded-[4px] bg-white/10 px-1.5 py-0.5 text-[9px] text-white/80">v2</span>
        </p>
        <p
          className="flex items-center gap-2.5 font-sans text-[11px] text-[#888888]"
          aria-live="polite"
        >
          <span className="tnum inline-flex min-w-[3ch] items-center justify-end gap-1">
            <ThumbsUp className="h-3 w-3 shrink-0 text-[#E60023]" aria-hidden="true" />
            <FlipNumber value={likes} />
            <span className="sr-only">liked</span>
          </span>
          <span className="tnum inline-flex min-w-[3ch] items-center justify-end gap-1">
            <ThumbsDown className="h-3 w-3 shrink-0" aria-hidden="true" />
            <FlipNumber value={nots} />
            <span className="sr-only">not for me</span>
          </span>
        </p>
      </div>
      <p className="mb-3 font-sans text-xs leading-relaxed text-[#888888]">
        You program what we stock — every vote teaches Hafflix what to acquire next. Decades, genres,
        hidden gems, not just this week&apos;s charts.
      </p>

      {showSkeleton ? (
        <div aria-label="Loading tuner" aria-busy="true" className="pb-6">
          {/* Geometry mirror of the deck + buttons: same rhythm (art 16/9,
              p-4 body, title / meta / genres / 3-line overview / providers
              row, h-11 buttons) so the swap never shifts. Static house
              wireframe — no pulse, no shimmer. */}
          <div className="sr-skeleton overflow-hidden !rounded-[12px]">
            <div className="aspect-[16/9] w-full rounded-t-[16px] border-b border-[#222222]" />
            <div className="space-y-2 p-5">
              <div className="h-[18px] w-1/2 rounded-[6px] border border-[#222222]" />
              <div className="h-3 w-2/3 rounded-[6px] border border-[#222222]" />
              <div className="h-3 w-full rounded-[6px] border border-[#222222]" />
              <div className="h-3 w-11/12 rounded-[6px] border border-[#222222]" />
              <div className="h-3 w-4/5 rounded-[6px] border border-[#222222]" />
              <div className="h-5 w-2/5 rounded-[6px] border border-[#222222]" />
            </div>
          </div>
          <div className="mt-3 flex items-center gap-2.5" aria-hidden="true">
            <div className="sr-skeleton h-11 flex-1 !rounded-[8px]" />
            <div className="sr-skeleton h-11 flex-1 !rounded-[8px]" />
          </div>
        </div>
      ) : showError ? (
        <div className="mb-6 rounded-[12px] border border-[#2C2C2C] bg-[#1A1A1A] p-4">
          <p className="font-sans text-[13px] text-rose-300">Tuner feed failed: {error}</p>
          <button
            type="button"
            onClick={() => {
              setError(null);
              void loadPage(nextPage);
            }}
            className="mt-2 h-9 rounded-[8px] border border-[#333333] bg-[#242424] px-4 font-sans text-[13px] font-medium text-white hover:bg-[#2A2A2A]"
          >
            Retry
          </button>
        </div>
      ) : caughtUp || !top ? (
        <motion.div
          initial={{ opacity: 0, y: 8, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: DUR, ease: EASE_ENTER }}
          className="mb-6 rounded-[12px] border border-[#2C2C2C] bg-[#1A1A1A] p-4 text-center"
        >
          <p className="font-sans text-[13px] font-medium text-white">You rated everything TMDB has</p>
          <p className="mt-1 font-sans text-xs text-[#888888]">
            {likes} liked · {nots} not for you.
          </p>
        </motion.div>
      ) : (
        <div
          role="group"
          aria-label="Tuner v2 exploration deck — use Left / Right arrow keys to rate"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") {
              e.preventDefault();
              commit("like");
            } else if (e.key === "ArrowLeft") {
              e.preventDefault();
              commit("not");
            }
          }}
          className="rounded-[12px] outline-none focus-visible:ring-2 focus-visible:ring-white/30"
        >
          {/* Static stack shell: no layout tween. The exiting card flies
              out (popLayout) while the new one rises in — height snaps once
              instead of fighting two competing animations. */}
          <div className="relative w-full">
            {/* Under-cards: animate up one slot as the top card leaves. */}
            {under
              .map((card, idx) => ({ card, i: idx + 1 }))
              .reverse()
              .map(({ card, i }) => (
                <motion.div
                  key={card.tmdb_id}
                  aria-hidden="true"
                  className="absolute inset-0 overflow-hidden rounded-[12px] border border-[#2A2A2A] bg-[#181818]"
                  initial={false}
                  animate={{ y: i * 10, scale: 1 - i * 0.05, opacity: i === 1 ? 0.6 : 0.35 }}
                  transition={{ duration: DUR, ease: EASE_OUT_QUINT }}
                  style={{ zIndex: 10 - i }}
                >
                  {card.backdrop_preview_url && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={card.backdrop_preview_url}
                      alt=""
                      draggable={false}
                      decoding="async"
                      className="pointer-events-none aspect-[16/9] w-full object-cover opacity-50"
                    />
                  )}
                </motion.div>
              ))}
            <AnimatePresence initial={false} custom={exitDir} mode="popLayout">
              <TopTunerCard
                key={top.tmdb_id}
                card={top}
                details={details.get(top.tmdb_id)}
                onCommit={commit}
              />
            </AnimatePresence>
          </div>

          {/* Pinned action bar: last in flow with its own bottom padding,
              so it rests flush against the modal edge. No separator. The
              synopsis above grows freely while the vote buttons hold still. */}
          <div className="sticky bottom-0 z-10 -mx-6 mt-3 bg-[#141414]/95 px-6 pb-6 pt-3 backdrop-blur-md sm:-mx-8 sm:px-8">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => commit("not")}
                aria-label={`Not for me: ${top.title}`}
                className="flex h-11 flex-1 items-center justify-center gap-2 rounded-[8px] border border-[#333333] bg-[#141414]/95 font-sans text-[13px] font-semibold text-white/90 transition-colors duration-150 ease-out hover:border-white/30 hover:bg-[#1A1A1A]"
              >
                <ThumbsDown className="h-4 w-4" aria-hidden="true" />
                Not for Me
              </button>
              <button
                type="button"
                onClick={() => commit("like")}
                aria-label={`Like: ${top.title}`}
                className="group flex h-11 flex-1 items-center justify-center gap-2 rounded-[8px] bg-[#E60023] font-sans text-[13px] font-semibold text-white shadow-sm transition-all duration-150 hover:bg-[#CC001F]"
              >
                <ThumbsUp className="h-4 w-4 transition-transform duration-150 group-hover:scale-105" aria-hidden="true" />
                Like
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
