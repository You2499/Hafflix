"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import Image from "next/image";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Masthead, type GuideTab } from "@/components/screenroom/Masthead";
import { Spotlight } from "@/components/screenroom/Spotlight";
import { SpotlightSkeleton } from "@/components/screenroom/SpotlightSkeleton";
import { CatalogGrid } from "@/components/screenroom/CatalogGrid";
import { ResumeRail } from "@/components/screenroom/ResumeRail";
import { GenreRails } from "@/components/screenroom/GenreRail";
import { PreparationRail } from "@/components/screenroom/PreparationRail";
import { PublishedModal } from "@/components/screenroom/TitleModal/PublishedModal";
import { ProcessingModal, UnavailableDialog } from "@/components/screenroom/TitleModal/ProcessingModal";
import { EmptyStage } from "@/components/screenroom/EmptyStage";
import { NoticeToast } from "@/components/screenroom/primitives/NoticeToast";
import { ErrorState } from "@/components/resilience/ErrorState";
import { WatchlistModal } from "@/components/screenroom/WatchlistModal";
import { ViewingHistoryModal } from "@/components/screenroom/ViewingHistoryModal";
import { UserSettingsModal } from "@/components/screenroom/UserSettingsModal";
import { useLibraryData } from "@/hooks/useLibraryData";
import { useAdaptiveTint } from "@/hooks/useAdaptiveTint";
import { useContinueWatching, ContinueItem } from "@/hooks/useContinueWatching";
import { useCatalog } from "@/hooks/useCatalog";
import { useDialogReturn } from "@/hooks/useDialogReturn";
import { useCompletionSwap } from "@/hooks/useCompletionSwap";
import { getViewerId } from "@/core/playback/watchState";
import { usePlayTitle } from "@/lib/watch-handoff";
import { readTitleIdFromUrl, writeTitleIdToUrl } from "@/lib/title-dialog-url";
import type { CatalogSort, SpotlightContext } from "@/lib/catalog-selectors";
import type { LibraryAsset, ProcessingJobCard } from "@/types/v3";

// App easing — matches the auth motion language (opacity-only entrances).
const EASE: [number, number, number, number] = [0, 0, 0.2, 1];

function friendlyError(message: string): { title: string; body: string } {  if (/processing/i.test(message)) {
    return { title: "Not ready yet", body: "This title is still being prepared." };
  }
  if (/HTTP 4\d\d/.test(message)) {
    return { title: "Not found", body: "It may have been removed. Pick something else." };
  }
  return { title: "Couldn’t load titles", body: "Check your connection and try again." };
}

const TAB_PARAM = "tab";

function readTabFromUrl(): GuideTab {
  if (typeof window === "undefined") return "home";
  try {
    const value = new URLSearchParams(window.location.search).get(TAB_PARAM);
    return value === "shows" || value === "movies" ? value : "home";
  } catch {
    return "home";
  }
}

function writeTabToUrl(tab: GuideTab) {
  try {
    const url = new URL(window.location.href);
    if (tab === "home") url.searchParams.delete(TAB_PARAM);
    else url.searchParams.set(TAB_PARAM, tab);
    window.history.replaceState(null, "", url.toString());
  } catch {
    // URL sync is best-effort — tab state itself always applies.
  }
}

export default function HafflixPage() {
  const { library, processing, isLoading, error, reload } = useLibraryData();
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<GuideTab>(readTabFromUrl);
  const [sort, setSort] = useState<CatalogSort>("recent");
  const { capture: captureReturn } = useDialogReturn();
  const { play, measuringId } = usePlayTitle();

  const handlePlay = useCallback((asset: LibraryAsset, resumeAt?: number) => {
    play(asset.id, resumeAt);
  }, [play]);

  const [selectedAsset, setSelectedAsset] = useState<LibraryAsset | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [watchlistOpen, setWatchlistOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Deep-link id from `?title=` while the library is still loading.
  // The dialog stays open in skeleton mode until the asset resolves.
  const [pendingTitleId, setPendingTitleId] = useState<string | null>(null);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [progressOpen, setProgressOpen] = useState(false);
  const [failedTitle, setFailedTitle] = useState<string | null>(null);
  const [failureOpen, setFailureOpen] = useState(false);
  const [toast, setToast] = useState<{ message: string; action?: { label: string; onPress: () => void } } | null>(null);

  const { items: continueItems, isLoading: continueLoading, remove: removeContinue, reload: reloadContinue } =
    useContinueWatching(!isLoading);
  const viewerId = getViewerId();
  const historyList = useQuery(api.history.list, { userId: viewerId });
  // Spotlight v2 signals: global rotation history (all viewers, Convex —
  // never localStorage) + this viewer's watchlist demand.
  const recentPicks = useQuery(api.spotlight.recentPicks, { limit: 14, userId: viewerId });
  const watchlistRows = useQuery(api.watchlist.list, { userId: viewerId });
  const publishedMovies = useQuery(api.movies.listPublished);
  const recordSpotlightPick = useMutation(api.spotlight.recordPick);
  const pruneMissingPicks = useMutation(api.spotlight.pruneMissing);
  const removeWatchlistRow = useMutation(api.watchlist.remove);
  // Finished titles sit out of the billboard; freshness comes from Convex
  // publish timestamps (set once on first sync, preserved on edits);
  // nearly-finished resumes carry urgency ("finish it before it's gone").
  const completedIds = useMemo(
    () => (historyList ?? []).filter((h) => h.completed).map((h) => h.assetId),
    [historyList],
  );
  const publishedAt = useMemo(() => {
    const map: Record<string, number> = {};
    for (const m of publishedMovies ?? []) {
      if (typeof m.publishedAt === "number") map[m.assetId] = m.publishedAt;
    }
    return map;
  }, [publishedMovies]);
  const urgentResumeIds = useMemo(
    () =>
      (continueItems ?? [])
        .filter((i) => {
          if (i.completed) return false;
          if (i.duration_seconds <= 0) return false;
          return i.position_seconds / i.duration_seconds >= 0.8;
        })
        .map((i) => i.asset_id),
    [continueItems],
  );
  const spotlightCtx: SpotlightContext = useMemo(
    () => ({
      watchlistIds: (watchlistRows ?? []).map((w) => w.assetId),
      completedIds,
      publishedAt,
      urgentResumeIds,
      recentPicks: (recentPicks ?? []).map((p) => ({ assetId: p.assetId, pickedAt: p.pickedAt })),
    }),
    [watchlistRows, completedIds, publishedAt, urgentResumeIds, recentPicks],
  );
  const isCompletedAsset = useCallback(
    (assetId: string): boolean =>
      historyList?.some((h) => h.assetId === assetId && h.completed) ?? false,
    [historyList],
  );
  const assetsById = useMemo(() => new Map(library.map((a) => [a.id, a])), [library]);

  // Rails paint atomically: genre rows hold their skeletons until Convex
  // continue-watching has ALSO resolved, so the resume rail can never pop
  // in late and shove content down. A grace timeout guarantees a Convex
  // stall degrades to "no resume rail" instead of wedging on skeletons.
  const [convexSettled, setConvexSettled] = useState(false);
  useEffect(() => {
    if (isLoading) {
      setConvexSettled(false);
      return;
    }
    if (!continueLoading) {
      setConvexSettled(true);
      return;
    }
    const timer = window.setTimeout(() => setConvexSettled(true), 5000);
    return () => window.clearTimeout(timer);
  }, [isLoading, continueLoading]);
  const railsReady = !isLoading && convexSettled;

  const catalog = useCatalog(library, processing, continueItems, search, sort, spotlightCtx);

  // Billboard stability policy (per viewer — every profile gets its own
  // hero, stored in Convex and subscribed realtime so all tabs and devices
  // converge). The hero changes only when (a) nothing is stored yet (first
  // run, or right after profile login clears it), (b) the stored hero
  // leaves the library or gets finished, (c) an admin pins another title,
  // (d) the viewer navigates tabs (explicit re-evaluation), or (e) a new
  // arrival published after the hero was saved outranks it — new titles
  // break through on their own, refreshes with no new arrivals keep it.
  // Adoption waits for every hero input (library + continue + publish
  // timestamps + stored state) so a slow query can never lock a premature
  // pick — this is what also fixes cold starts for brand-new profiles.
  // Per-tab heroes: Home, Shows and Movies freeze independently (same
  // picker and pool today — per-tab candidate pools plug in here later).
  const heroState = useQuery(api.spotlight.getState, { userId: viewerId, tab });
  const saveHeroState = useMutation(api.spotlight.saveState);
  const heroSettled =
    railsReady && publishedMovies !== undefined && heroState !== undefined;
  const [heroRepick, setHeroRepick] = useState(0);
  const liveHeroId = catalog.heroPick?.id ?? null;
  const completedSet = useMemo(() => new Set(completedIds), [completedIds]);
  const lastKnownHeroIdRef = useRef<string | null>(null);
  const storedHeroId = heroState?.assetId ?? lastKnownHeroIdRef.current ?? liveHeroId;
  useEffect(() => {
    if (heroState?.assetId) {
      lastKnownHeroIdRef.current = heroState.assetId;
    }
  }, [heroState?.assetId]);
  // Switch cover: while a new hero is decided-but-not-yet-displayed (tab
  // return, pin/unpin, breakthrough), the skeleton stays OVER the old hero
  // — you never watch Mayday become Tony. decidedRef tracks the verdict,
  // the cover lifts only when the displayed card matches it. A backstop
  // lifts a wedged cover (failed save) so it can never stick.
  const decidedRef = useRef<string | null>(null);
  const [coverLift, setCoverLift] = useState(false);
  // Admin pin over Convex realtime (mirror of the backend spotlight.json):
  // viewers react instantly instead of waiting on the library poll. Seeded
  // once from the backend value so a fresh table converges instead of
  // wedging on empty.
  const pinRow = useQuery(api.spotlight.getPin, {});
  const setPinRow = useMutation(api.spotlight.setPin);
  const pinSeeded = useRef(false);
  const libraryPin = library.find((a) => a.isSpotlight)?.id ?? null;
  const lastLibraryPin = useRef<string | null | undefined>(undefined);
  const libraryPinAt = useRef(0);
  useEffect(() => {
    if (pinSeeded.current || pinRow !== null || isLoading) return;
    pinSeeded.current = true;
    setPinRow({ assetId: libraryPin ?? undefined }).catch(() => undefined);
  }, [pinRow, isLoading, libraryPin, setPinRow]);
  const pinned = (() => {
    // Last-writer-wins between the realtime row and the backend poll: a
    // seed-once mirror would shadow later backend edits forever (that was
    // the stuck-Tony bug — direct backend PUTs never reached the UI).
    // Whichever source changed most recently wins; ties go realtime.
    const row = pinRow ?? null;
    const lib = libraryPin;
    if (!row) return lib;
    const rowAt = row.updatedAt ?? 0;
    if (lib !== lastLibraryPin.current) {
      lastLibraryPin.current = lib;
      libraryPinAt.current = Date.now();
    }
    return rowAt >= libraryPinAt.current ? (row.assetId ?? null) : lib;
  })();
  const prevPinned = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!liveHeroId || !heroSettled) {
      if (heroRepick > 0) setHeroRepick(0);
      return;
    }
    const storedMissing = !storedHeroId || !assetsById.has(storedHeroId);
    const storedFinished = !!storedHeroId && completedSet.has(storedHeroId);
    let next: string | null = null;
    if (pinned && pinned !== storedHeroId) next = pinned;
    // Unpin event (pin -> nothing): the frozen admin pick is now invalid,
    // re-pick the live winner immediately — no tab switch required.
    else if (prevPinned.current && !pinned) next = liveHeroId;
    else if (storedMissing || storedFinished) next = liveHeroId;
    else if (heroRepick > 0 && storedHeroId !== liveHeroId) next = liveHeroId;
    else if (storedHeroId !== liveHeroId) {
      const livePub = publishedAt[liveHeroId];
      if (typeof livePub === "number" && livePub > (heroState?.savedAt ?? 0)) {
        next = liveHeroId;
      }
    }
    const hadPin = prevPinned.current;
    prevPinned.current = pinned;
    const decided = next ?? storedHeroId;
    if (decided !== decidedRef.current) {
      decidedRef.current = decided;
      setCoverLift(false);
    }
    if (next) {
      const reason = pinned && pinned !== storedHeroId ? "pin"
        : hadPin && !pinned ? "unpin"
        : storedMissing || storedFinished ? "invalid"
        : heroRepick > 0 ? "tab-switch"
        : "breakthrough";
      if (typeof window !== "undefined") {
        // eslint-disable-next-line no-console
        console.info(
          `[spotlight:${reason}] tab=${tab} stored=${storedHeroId} live=${liveHeroId} pinned=${pinned} -> ${next}`,
        );
      }
      saveHeroState({ userId: viewerId, assetId: next, tab }).catch(() => undefined);
    }
    if (heroRepick > 0) setHeroRepick(0);
  }, [liveHeroId, storedHeroId, heroRepick, assetsById, heroSettled, library, completedSet, publishedAt, heroState, pinned, viewerId, tab, saveHeroState]);
  const frozenHeroId = storedHeroId;
  // No live fallback: painting catalog.heroPick before every hero input
  // settles is what flashed Invite-then-Mayday on every load. Pre-settle
  // renders the skeleton (below) instead — one correct paint, zero swap.
  const heroAsset = frozenHeroId ? (assetsById.get(frozenHeroId) ?? null) : null;
  const displayedId = heroAsset?.id ?? null;
  const switchCover =
    heroAsset != null &&
    decidedRef.current != null &&
    decidedRef.current !== displayedId &&
    !coverLift;
  // No timed backstop: the switch cover lifts ONLY when the displayed card
  // matches the decision (decidedRef effect below clears coverLift on match
  // via Spotlight onReady). A stalled cover is correct — boxes persist.
  useEffect(() => {
    if (decidedRef.current && decidedRef.current === displayedId) {
      setCoverLift(true);
    } else if (!heroAsset) {
      setCoverLift(true);
    }
  }, [displayedId, heroAsset]);
  // Legacy browser keys from the pre-Convex freeze (hafflix:hero:*) are
  // unread dead weight — remove once per profile.
  useEffect(() => {
    try {
      window.localStorage.removeItem(`hafflix:hero:${viewerId}`);
    } catch {
      // Ignore.
    }
  }, [viewerId]);

  const handleTabChange = useCallback((next: GuideTab) => {
    setTab(next);
    writeTabToUrl(next);
    // Dismiss any open dialog: keeps modal state clean across tabs
    setDetailsOpen(false);
    setProgressOpen(false);
    setFailureOpen(false);
    setWatchlistOpen(false);
    setHistoryOpen(false);
    setSettingsOpen(false);
  }, []);

  // Record the displayed billboard pick per viewer (deduped per asset
  // per day server-side). Drives that viewer's own rotation — one
  // profile's hero never affects another's.
  const displayedHeroId = frozenHeroId ?? null;
  useEffect(() => {
    if (!displayedHeroId || isLoading || !railsReady) return;
    recordSpotlightPick({ assetId: displayedHeroId, userId: viewerId }).catch(() => undefined);
  }, [displayedHeroId, isLoading, railsReady, recordSpotlightPick, viewerId]);
  // Churn hygiene, once per library snapshot: drop rotation picks and
  // watchlist rows whose assets left the shelf, so dead titles can never
  // score, haunt the rail, or collect demand points.
  const hygieneRef = useRef<string | null>(null);
  useEffect(() => {
    if (!railsReady) return;
    const ids = library.map((a) => a.id);
    const sig = [...ids].sort().join(",");
    if (hygieneRef.current === sig) return;
    hygieneRef.current = sig;
    const alive = new Set(ids);
    pruneMissingPicks({ assetIds: ids }).catch(() => undefined);
    for (const w of watchlistRows ?? []) {
      if (!alive.has(w.assetId)) {
        removeWatchlistRow({ userId: viewerId, assetId: w.assetId }).catch(() => undefined);
      }
    }
  }, [railsReady, library, watchlistRows, viewerId, pruneMissingPicks, removeWatchlistRow]);

  const restoreContinue = useCallback((item: ContinueItem) => {
    void fetch(`/api/v3/watch/${encodeURIComponent(item.asset_id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-User-ID": getViewerId() },
      body: JSON.stringify({
        position_seconds: item.position_seconds,
        duration_seconds: Math.max(0.001, item.duration_seconds),
        completed: false,
      }),
    })
      .catch(() => undefined)
      .finally(() => reloadContinue());
    setToast({ message: "Restored to continue watching" });
  }, [reloadContinue]);

  const restoreRef = useRef<(() => void) | null>(null);
  const openDetails = useCallback((asset: LibraryAsset) => {
    restoreRef.current = captureReturn();
    setSelectedAsset(asset);
    setDetailsOpen(true);
    setPendingTitleId(null);
    writeTitleIdToUrl(asset.id);
  }, [captureReturn]);
  const closeDetails = useCallback(() => {
    setDetailsOpen(false);
    setPendingTitleId(null);
    writeTitleIdToUrl(null);
    restoreRef.current?.();
    restoreRef.current = null;
  }, []);

  const openProgress = useCallback((job: ProcessingJobCard) => {
    restoreRef.current = captureReturn();
    setSelectedJobId(job.id);
    setProgressOpen(true);
  }, [captureReturn]);
  const closeProgress = useCallback(() => {
    setProgressOpen(false);
    restoreRef.current?.();
    restoreRef.current = null;
  }, []);

  const openFailure = useCallback((title: string) => {
    setFailedTitle(title);
    setFailureOpen(true);
  }, []);

  const selectedJob = useMemo(
    () => processing.find((j) => j.id === selectedJobId) ?? null,
    [processing, selectedJobId],
  );

  const justFinished = useCompletionSwap(processing, library, selectedJobId, progressOpen);
  useEffect(() => {
    if (justFinished && progressOpen) {
      setProgressOpen(false);
      setSelectedAsset(justFinished);
      setDetailsOpen(true);
      setPendingTitleId(null);
      writeTitleIdToUrl(justFinished.id);
    }
  }, [justFinished, progressOpen]);

  // Refresh restore: re-open the title modal from `?title=<assetId>`.
  // While the library is loading the dialog renders skeleton content;
  // once the library resolves it swaps in the real asset. A stale id
  // (library loaded, no match) clears the param and stays closed.
  // Closing the dialog clears the param, which stops this effect from
  // re-opening — so an explicit close always wins.
  useEffect(() => {
    if (detailsOpen && selectedAsset) return;
    const id = pendingTitleId ?? readTitleIdFromUrl();
    if (!id) return;
    const match = assetsById.get(id);
    if (match) {
      if (!detailsOpen) restoreRef.current = captureReturn();
      setSelectedAsset(match);
      setDetailsOpen(true);
      setPendingTitleId(null);
    } else if (isLoading) {
      if (!detailsOpen) {
        setSelectedAsset(null);
        setDetailsOpen(true);
      }
      if (pendingTitleId !== id) setPendingTitleId(id);
    } else {
      if (detailsOpen && !selectedAsset) setDetailsOpen(false);
      setPendingTitleId(null);
      writeTitleIdToUrl(null);
    }
  }, [assetsById, isLoading, detailsOpen, selectedAsset, pendingTitleId, captureReturn]);

  // Back/forward navigation: keep the modal in sync with `?title=`.
  useEffect(() => {
    const handlePopState = () => {
      const id = readTitleIdFromUrl();
      if (!id) {
        if (detailsOpen) closeDetails();
        return;
      }
      if (detailsOpen && (selectedAsset?.id === id || pendingTitleId === id)) return;
      const match = assetsById.get(id);
      if (match) {
        openDetails(match);
      } else if (isLoading) {
        setSelectedAsset(null);
        setDetailsOpen(true);
        setPendingTitleId(id);
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, [assetsById, isLoading, detailsOpen, selectedAsset, pendingTitleId, openDetails, closeDetails]);

  const resumeFor = useCallback((asset: LibraryAsset): string | null => {
    const item = continueItems.find((i) => i.asset_id === asset.id);
    if (!item || !asset.durationSeconds) return item && item.position_seconds > 30 ? "Resume" : null;
    const remaining = Math.max(0, asset.durationSeconds - item.position_seconds);
    if (item.position_seconds <= 30 || remaining <= 0) return null;
    if (remaining < 60) return "Play";
    return "Resume";
  }, [continueItems]);

  // Time-left copy for the progress row under the Play button.
  const resumeTimeLeftFor = useCallback((asset: LibraryAsset): string | null => {
    const item = continueItems.find((i) => i.asset_id === asset.id);
    if (!item || !asset.durationSeconds) return null;
    const remaining = Math.max(0, asset.durationSeconds - item.position_seconds);
    if (item.position_seconds <= 30 || remaining <= 60) return null;
    if (remaining < 3600) return `${Math.round(remaining / 60)} min left`;
    return `${Math.floor(remaining / 3600)} h ${Math.round((remaining % 3600) / 60)} min left`;
  }, [continueItems]);

  // Watch-progress fraction for the details Play button rule. Shown only
  // when a resume label exists, so text and rule never disagree.
  const resumeFractionFor = useCallback((asset: LibraryAsset): number | null => {
    const item = continueItems.find((i) => i.asset_id === asset.id);
    if (!item || !item.duration_seconds) return null;
    const fraction = item.position_seconds / item.duration_seconds;
    if (!(fraction > 0) || !(fraction < 1)) return null;
    return Math.min(0.99, Math.max(0.02, fraction));
  }, [continueItems]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 8000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const isSearching = search.trim().length > 0;
  // Spotlight is strictly for published titles in the library — never promote a processing job to hero when library is empty
  const hasHeroContent = library.length > 0 && heroAsset != null;
  const showContinue = continueItems.some((i) => assetsById.has(i.asset_id)) && !isSearching;

  // Preparation rail jobs: show active processing jobs
  const railJobs = catalog.active;

  // Adaptive page wash: Root wash applies ONLY to the Home tab when published titles exist
  // and the spotlight billboard is ready. Shows and Movies have their own scoped brand bloom.
  const heroArt =
    tab === "home" && !isSearching && library.length > 0 && heroAsset
      ? (heroAsset.backdropUrl || heroAsset.posterUrl || null)
      : null;
  const heroTint = useAdaptiveTint(heroArt);

  // Billboard cover: the skeleton stays mounted OVER the decoding card and
  // lifts smoothly when the card reports full reveal — skeleton → complete card
  // with no empty middle state, ever.
  const heroCoverId = heroAsset?.id ?? null;
  const [spotReady, setSpotReady] = useState(false);
  const markSpotReady = useCallback(() => {
    setSpotReady(true);
    setCoverLift(true);
  }, []);
  const prevHeroCoverIdRef = useRef<string | null>(null);
  useEffect(() => {
    // Only reset spotReady when the hero asset ID ACTUALLY changes to a different title!
    if (heroCoverId && prevHeroCoverIdRef.current && heroCoverId !== prevHeroCoverIdRef.current) {
      setSpotReady(false);
    }
    prevHeroCoverIdRef.current = heroCoverId;
  }, [heroCoverId]);

  // Synchronized adaptive wash visibility on Home:
  // Root wash is active ONLY when on Home, with published titles, and spotlight is ready.
  // Never active when library is empty or on other tabs.
  const isWashVisible = Boolean(
    tab === "home" && heroTint && library.length > 0 && heroAsset && spotReady
  );

  const handleOpenQueueOrProgress = useCallback(() => {
    const job = catalog.active[0] || processing[0];
    if (job) {
      setSelectedJobId(job.id);
    }
    setProgressOpen(true);
  }, [catalog.active, processing]);

  return (
    <div className="relative min-h-screen bg-[#0A0A0A] font-sans text-white">
      {/* Adaptive page wash: hero-sampled hue emitted from the spotlight —
          primary bloom in the profile-selector diffusion curve, plus a low
          drift carrying hue down behind the rails, easing to page black
          deep down. Part of the page (scrolls with content); every stop is
          px-anchored from the top, so rails landing below never shift it
          and content always layers above it. Hue glides and opacity fades
          via pure CSS, so hero swaps never pop. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 top-0 overflow-hidden">
        <div
          className={`absolute inset-x-0 top-0 h-[1100px] transition-[opacity,background-color] ${
            isWashVisible ? "duration-700 ease-out" : "duration-150 ease-in"
          }`}
          style={{
            backgroundColor: isWashVisible ? (heroTint ?? "transparent") : "transparent",
            opacity: isWashVisible ? 0.55 : 0,
            maskImage:
              "radial-gradient(120% 90% at 50% 340px, black 0%, rgba(0,0,0,0.35) 45%, transparent 72%)",
            WebkitMaskImage:
              "radial-gradient(120% 90% at 50% 340px, black 0%, rgba(0,0,0,0.35) 45%, transparent 72%)",
          }}
        />
        <div
          className={`absolute inset-x-0 top-0 h-[2200px] transition-[opacity,background-color] ${
            isWashVisible ? "duration-700 ease-out" : "duration-150 ease-in"
          }`}
          style={{
            backgroundColor: isWashVisible ? (heroTint ?? "transparent") : "transparent",
            opacity: isWashVisible ? 0.3 : 0,
            maskImage:
              "linear-gradient(to bottom, black 0px, transparent 2000px)",
            WebkitMaskImage:
              "linear-gradient(to bottom, black 0px, transparent 2000px)",
          }}
        />
        <div
          className="absolute inset-x-0 top-0 h-[2600px]"
          style={{
            background:
              "linear-gradient(to bottom, rgba(10,10,10,0) 0px, rgba(10,10,10,0.35) 1000px, rgba(10,10,10,0.7) 1800px, #0A0A0A 2400px)",
          }}
        />
      </div>
      <Masthead
        searchQuery={search}
        onSearchChange={(query) => {
          setSearch(query);
          // Search lives on Home — typing there returns from a placeholder.
          if (query.trim() && tab !== "home") handleTabChange("home");
        }}
        onOpenWatchlist={() => setWatchlistOpen(true)}
        onOpenHistory={() => setHistoryOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        activeTab={tab}
        onTabChange={handleTabChange}
      />

      {/* Content crossfades smoothly across tabs and search mode */}
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={isSearching ? "search" : tab}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.22, ease: [0.25, 0.1, 0.25, 1] }}
          className="relative"
        >
      {/* Search mode: displays search results in catalog grid */}
      {isSearching ? (
        <main className="px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14 pt-24 pb-12">
          <span className="sr-only" role="status" aria-live="polite">
            {`${catalog.counts.total} titles`}
          </span>

          {error && (
            <div className="mt-8">
              {(() => {
                const friendly = friendlyError(error);
                return (
                  <ErrorState
                    title={friendly.title}
                    message={friendly.body}
                    onRetry={reload}
                  />
                );
              })()}
            </div>
          )}

          <div className="mt-8">
            <CatalogGrid
              assets={catalog.visible}
              isLoading={isLoading}
              onOpenDetails={openDetails}
              onPlay={handlePlay}
              playingId={measuringId}
            />
            {!isLoading && catalog.visible.length === 0 && (
              <EmptyStage
                kind="search"
                query={search.trim() || undefined}
                onReset={() => setSearch("")}
              />
            )}
          </div>
        </main>
      ) : tab !== "home" ? (
        /* Brand billboard — the exact spotlight shell/geometry, centered
           mark with brand ambient glow. Shows and Movies tabs. */
        <main
          aria-label={tab === "shows" ? "Shows" : "Movies"}
          className="relative px-3 pt-[76px] sm:px-6 sm:pt-[92px] md:px-8 lg:px-10 xl:px-12 pb-20"
        >
          {/* Crimson brand ambient bloom — full bold signature intensity (0.55 top bloom + 0.3 deep drift) */}
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 -top-24 h-[2200px] overflow-hidden">
            <div
              className="absolute inset-x-0 top-0 h-[1100px] transition-opacity duration-500 ease-out"
              style={{
                backgroundColor: "#E60023",
                opacity: 0.55,
                maskImage:
                  "radial-gradient(120% 90% at 50% 340px, black 0%, rgba(0,0,0,0.35) 45%, transparent 72%)",
                WebkitMaskImage:
                  "radial-gradient(120% 90% at 50% 340px, black 0%, rgba(0,0,0,0.35) 45%, transparent 72%)",
              }}
            />
            <div
              className="absolute inset-x-0 top-0 h-[2200px] transition-opacity duration-500 ease-out"
              style={{
                backgroundColor: "#E60023",
                opacity: 0.3,
                maskImage:
                  "linear-gradient(to bottom, black 0px, transparent 2000px)",
                WebkitMaskImage:
                  "linear-gradient(to bottom, black 0px, transparent 2000px)",
              }}
            />
          </div>

          <section
            aria-label={tab === "shows" ? "Shows" : "Movies"}
            className="relative z-10 w-full overflow-hidden rounded-[20px] bg-[#0A0A0A] shadow-[0_24px_80px_rgba(0,0,0,0.55)] sm:rounded-[24px]"
          >
            <div className="flex min-h-[440px] w-full items-center justify-center px-6 sm:min-h-[560px] lg:min-h-[75vh]">
              <Image
                src="/hafflix-logo.png"
                alt="Hafflix"
                width={640}
                height={181}
                priority
                className="h-10 w-auto object-contain opacity-90 sm:h-12"
              />
            </div>
          </section>
        </main>
      ) : library.length === 0 && !isLoading ? (
        /* Clean empty stage when library is empty — NO spotlight billboard, zero black flash */
        <main className="px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14 pt-28 pb-20">
          <EmptyStage
            kind={catalog.active.length > 0 ? "preparing" : "library"}
            onViewQueue={handleOpenQueueOrProgress}
            onReset={undefined}
          />
        </main>
      ) : (
        /* Home tab with published titles or loading state */
        <>
          {/* Billboard slot: hero content when ready, else skeleton while library is loading */}
          {hasHeroContent && heroAsset ? (
            <div className="relative px-3 pt-[76px] sm:px-6 sm:pt-[92px] md:px-8 lg:px-10 xl:px-12">
              <Spotlight
                key={heroAsset.id}
                asset={heroAsset}
                onOpenDetails={openDetails}
                onReady={markSpotReady}
              />
            </div>
          ) : isLoading ? (
            <div className="px-3 pt-[76px] sm:px-6 sm:pt-[92px] md:px-8 lg:px-10 xl:px-12">
              <SpotlightSkeleton />
            </div>
          ) : null}

          <div className="relative z-20 pb-20">
            {tab === "home" && (railJobs.length > 0 || catalog.failed.length > 0) && (
              <PreparationRail
                jobs={railJobs}
                failed={catalog.failed}
                onOpenJob={openProgress}
                onOpenFailed={openFailure}
              />
            )}

            {showContinue && (
              <ResumeRail
                items={continueItems.filter((i) => assetsById.has(i.asset_id))}
                assetsById={assetsById}
                onOpenDetails={openDetails}
                onPlay={handlePlay}
                playingId={measuringId}
                onRemove={(assetId) => {
                  const item = continueItems.find((i) => i.asset_id === assetId);
                  removeContinue(assetId);
                  if (item) {
                    setToast({
                      message: "Removed from continue watching",
                      action: { label: "Undo", onPress: () => restoreContinue(item) },
                    });
                  }
                }}
                onRestore={restoreContinue}
              />
            )}

            <GenreRails
              rows={catalog.genreRows}
              isLoading={!railsReady}
              onOpenDetails={openDetails}
              onPlay={handlePlay}
              playingId={measuringId}
            />
          </div>

          {error && (
            <main className="px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14 py-10">
              {(() => {
                const friendly = friendlyError(error);
                return (
                  <ErrorState
                    title={friendly.title}
                    message={friendly.body}
                    onRetry={reload}
                  />
                );
              })()}
            </main>
          )}

          {!isLoading && !error && library.length > 0 && catalog.genreRows.length === 0 && (
            <main className="px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14 py-10">
              <EmptyStage kind="unenriched" onReset={undefined} />
            </main>
          )}
        </>
      )}
      </motion.div>
      </AnimatePresence>

      <PublishedModal
        asset={selectedAsset}
        isOpen={detailsOpen}
        onClose={closeDetails}
        resumeLabel={selectedAsset ? resumeFor(selectedAsset) : null}
        resumeTimeLeft={selectedAsset ? resumeTimeLeftFor(selectedAsset) : null}
        resumeFraction={
          selectedAsset && resumeFor(selectedAsset) ? resumeFractionFor(selectedAsset) : null
        }
        isCompleted={selectedAsset ? isCompletedAsset(selectedAsset.id) : false}
      />

      <WatchlistModal
        open={watchlistOpen}
        onClose={() => setWatchlistOpen(false)}
        onPlay={handlePlay}
        onOpenDetails={openDetails}
        assetsById={assetsById}
      />

      <ViewingHistoryModal
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        onPlay={handlePlay}
        onOpenDetails={openDetails}
        assetsById={assetsById}
      />

      <UserSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />

      <ProcessingModal
        job={selectedJob}
        posterUrl={
          selectedJob
            ? (assetsById.get(selectedJob.assetId)?.titleTreatmentSourceUrl ??
              assetsById.get(selectedJob.assetId)?.posterUrl ??
              selectedJob.posterUrl ?? null)
            : null
        }
        isOpen={progressOpen}
        onClose={closeProgress}
        finishedAsset={justFinished}
      />

      <UnavailableDialog
        title={failedTitle}
        isOpen={failureOpen}
        onClose={() => setFailureOpen(false)}
      />

      <NoticeToast
        message={toast?.message ?? null}
        action={toast?.action ?? null}
        onDismiss={() => setToast(null)}
      />
    </div>
  );
}
