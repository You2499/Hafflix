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
import { TasteProfileModal } from "@/components/screenroom/TasteProfileModal";
import { useLibraryData } from "@/hooks/useLibraryData";
import { useAdaptiveTint } from "@/hooks/useAdaptiveTint";
import { useContinueWatching, ContinueItem } from "@/hooks/useContinueWatching";
import { useCatalog } from "@/hooks/useCatalog";
import { useFeatureFlag } from "@/hooks/useFeatureFlag";
import { useDialogReturn } from "@/hooks/useDialogReturn";
import { useCompletionSwap } from "@/hooks/useCompletionSwap";
import { useAuth } from "@/components/auth/AuthProvider";
import { getViewerId } from "@/core/playback/watchState";
import { usePlayTitle } from "@/lib/watch-handoff";
import { readTitleIdFromUrl, writeTitleIdToUrl } from "@/lib/title-dialog-url";
import { stingerJumpFor, type CatalogSort, type SpotlightContext } from "@/lib/catalog-selectors";
import type { LibraryAsset, ProcessingJobCard } from "@/types/v3";
import {
  getActiveSessionHero,
  setActiveSessionHero,
  clearActiveSessionHero,
  consumePlayerExit,
} from "@/lib/spotlight-session";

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
  // Player return detection (both mid-movie "Back to browse" and outro exit)
  const [returnedFromWatchId, setReturnedFromWatchId] = useState<string | null>(() => consumePlayerExit());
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
  const [tasteOpen, setTasteOpen] = useState(false);
  // Hafflix Intelligence flag — modal (and its menu entry in Masthead)
  // unmount entirely when off. Default true while loading: no flicker.
  const intelligenceEnabled = useFeatureFlag("hafflix-intelligence", true);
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
  const resetProgressMutation = useMutation(api.continueWatching.resetProgress);
  const saveProgressMutation = useMutation(api.continueWatching.saveProgress);
  const reopenHistoryMutation = useMutation(api.history.reopen);
  const updateMovieTintsMutation = useMutation(api.movies.updateMovieTints);

  // Restart from the beginning: zero both progress stores first so the
  // player hydrates 0 instead of racing the old resume point, then play.
  const handleRestart = useCallback(async (asset: LibraryAsset) => {
    const duration = asset.durationSeconds ?? 0;
    try {
      await resetProgressMutation({ userId: viewerId, assetId: asset.id });
    } catch {
      // Player persist heals forward regardless.
    }
    try {
      // A restart opens a new screening: flip any finished history row back
      // to in-progress so one title never reads completed and watching at
      // once. Best-effort; the next completion re-stamps it.
      await reopenHistoryMutation({ userId: viewerId, assetId: asset.id });
    } catch {
      // Non-fatal.
    }
    if (duration > 0) {
      try {
        await fetch(`/api/v3/watch/${encodeURIComponent(asset.id)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", "X-User-ID": viewerId },
          body: JSON.stringify({
            position_seconds: 0,
            duration_seconds: duration,
            completed: false,
          }),
        });
      } catch {
        // Player persist heals forward regardless.
      }
    }
    play(asset.id, 0);
  }, [play, resetProgressMutation, reopenHistoryMutation, viewerId]);

  // Stinger jump persistence: write the stinger start as the position in
  // both stores (rail consistency). Navigation carries force so hydration
  // is deterministic regardless of write races.
  const persistStingerJump = useCallback(async (asset: LibraryAsset, at: number) => {
    const target = Math.max(0, Math.floor(at));
    const duration = asset.durationSeconds ?? 0;
    try {
      await saveProgressMutation({
        userId: viewerId,
        assetId: asset.id,
        position_seconds: target,
        duration_seconds: Math.max(0.001, duration),
        completed: false,
        movie: {
          title: asset.title,
          posterUrl: asset.posterUrl ?? undefined,
          backdropUrl: asset.backdropUrl ?? undefined,
          releaseYear: asset.releaseYear ?? undefined,
          runtimeMin: asset.runtimeMin ?? undefined,
          synopsis: asset.synopsis ?? undefined,
        },
      });
    } catch {
      // Player persist heals forward regardless.
    }
    if (duration > 0) {
      try {
        await fetch(`/api/v3/watch/${encodeURIComponent(asset.id)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", "X-User-ID": viewerId },
          body: JSON.stringify({
            position_seconds: target,
            duration_seconds: duration,
            completed: false,
          }),
        });
      } catch {
        // Player persist heals forward regardless.
      }
    }
  }, [saveProgressMutation, viewerId]);

  const handleStingerJump = useCallback(async (asset: LibraryAsset, at: number) => {
    await persistStingerJump(asset, at);
    // Standard -5s rewind applies on landing.
    play(asset.id, Math.max(0, Math.floor(at)), true);
  }, [play, persistStingerJump]);

  // Stinger jump for the open details modal (same rule as the rail).
  const selectedStingerJump = useMemo(() => {
    if (!selectedAsset) return null;
    const item = continueItems.find((i) => i.asset_id === selectedAsset.id);
    if (!item) return null;
    return stingerJumpFor(selectedAsset, item.position_seconds, item.duration_seconds);
  }, [selectedAsset, continueItems]);

  // Restart shortcut belongs only to titles with live Continue state.
  const selectedHasActiveProgress = useMemo(() => {
    if (!selectedAsset) return false;
    const item = continueItems.find((i) => i.asset_id === selectedAsset.id);
    return Boolean(item && !item.completed && item.position_seconds > 30);
  }, [selectedAsset, continueItems]);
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
  // Persistent viewer taste vector: centroid of completed titles' 256d
  // EmbeddingGemma 2 embeddings from viewing history. Outlives library churn.
  // Falls back to the live catalog by assetId: rows recorded before vectors
  // existed (or while the movie doc was momentarily missing) still count.
  const viewerTasteVector = useMemo(() => {
    if (!historyList || historyList.length === 0) return undefined;
    const movieEmbById = new Map<string, number[]>();
    for (const m of publishedMovies ?? []) {
      if (Array.isArray(m.embedding) && m.embedding.length > 0) {
        movieEmbById.set(m.assetId, m.embedding);
      }
    }
    const vecs: number[][] = [];
    for (const h of historyList) {
      if (!h.completed) continue;
      const rowVec = (h as { embedding?: number[] }).embedding;
      if (Array.isArray(rowVec) && rowVec.length > 0) {
        vecs.push(rowVec);
        continue;
      }
      const liveVec = movieEmbById.get(h.assetId);
      if (liveVec) vecs.push(liveVec);
    }
    const completedWithVectors = vecs.filter((v) => v.length > 0);
    if (completedWithVectors.length === 0) return undefined;

    const dim = completedWithVectors[0].length;
    const sameDim = completedWithVectors.filter((v) => v.length === dim);
    if (sameDim.length === 0) return undefined;
    const centroid = new Array<number>(dim).fill(0);
    for (const vec of sameDim) {
      for (let i = 0; i < dim; i++) {
        centroid[i] += vec[i];
      }
    }
    let normSq = 0;
    for (let i = 0; i < dim; i++) {
      centroid[i] /= sameDim.length;
      normSq += centroid[i] * centroid[i];
    }
    const norm = Math.sqrt(normSq);
    if (norm > 0) {
      for (let i = 0; i < dim; i++) {
        centroid[i] /= norm;
      }
    }
    return centroid;
  }, [historyList, publishedMovies]);
  const spotlightCtx: SpotlightContext = useMemo(
    () => ({
      watchlistIds: (watchlistRows ?? []).map((w) => w.assetId),
      completedIds,
      publishedAt,
      urgentResumeIds,
      recentPicks: (recentPicks ?? []).map((p) => ({ assetId: p.assetId, pickedAt: p.pickedAt })),
      viewerTasteVector,
      tab,
      recentlyWatchedId: returnedFromWatchId,
    }),
    [watchlistRows, completedIds, publishedAt, urgentResumeIds, recentPicks, viewerTasteVector, tab, returnedFromWatchId],
  );
  // A title with an active continue row is mid-screening no matter what
  // the history audit says — the audit flips on restart, but rows written
  // before that (or by older builds) must never freeze the modal on
  // "Watch Again" while the title sits in Continue Watching.
  const isCompletedAsset = useCallback(
    (assetId: string): boolean => {
      const finished =
        historyList?.some((h) => h.assetId === assetId && h.completed) ?? false;
      if (!finished) return false;
      const active = continueItems.find((i) => i.asset_id === assetId);
      if (active && !active.completed && active.position_seconds > 30) return false;
      return true;
    },
    [historyList, continueItems],
  );
  // Resilient catalog hydration: use disk-verified library with Convex fallback
  const effectiveLibrary = useMemo(() => {
    if (library.length > 0) return library;
    if (!publishedMovies || publishedMovies.length === 0) return [];
    return publishedMovies.map((m) => ({
      id: m.assetId,
      title: m.title,
      durationSeconds: m.durationSeconds,
      posterUrl: m.posterUrl ?? null,
      backdropUrl: m.backdropUrl ?? null,
      titleTreatmentUrl: m.titleTreatmentUrl ?? null,
      titleTreatmentSourceUrl: m.titleTreatmentSourceUrl ?? null,
      titleTreatmentDisplay: (m as any).titleTreatmentDisplay ?? null,
      masterManifestUrl: `/media/${m.assetId}/master.m3u8`,
      quality: {
        resolution: m.qualityBadges?.resolution ?? "2160p",
        tierKey: m.qualityBadges?.tierKey ?? "t2160",
        hdr: m.qualityBadges?.hdr ?? null,
        dolbyVision: m.qualityBadges?.dolbyVision ?? false,
        audioChannels: m.qualityBadges?.audioChannels ?? 6,
        audioLabel: m.qualityBadges?.audioLabel ?? "AAC",
        fps: m.qualityBadges?.fps ?? 24,
        languages: m.qualityBadges?.languages ?? ["eng"],
      },
      releaseYear: m.releaseYear ?? null,
      synopsis: m.synopsis ?? null,
      genres: m.genres ?? [],
      runtimeMin: m.runtimeMin ?? null,
      embedding: (m as { embedding?: number[] | null }).embedding ?? null,
      thematicRails: m.thematicRails ?? [],
      spotlightChips: m.spotlightChips ?? [],
      hasPostCredits: m.hasPostCredits ?? false,
    })) as LibraryAsset[];
  }, [library, publishedMovies]);

  const assetsById = useMemo(() => new Map(effectiveLibrary.map((a) => [a.id, a])), [effectiveLibrary]);

  // Rails paint atomically: genre rows hold their skeletons until Convex
  // continue-watching has ALSO resolved, so the resume rail can never pop
  // in late and shove content down. A grace timeout guarantees a Convex
  // stall degrades to "no resume rail" instead of wedging on skeletons.
  const [convexSettled, setConvexSettled] = useState(false);
  useEffect(() => {
    if (isLoading && effectiveLibrary.length === 0) {
      setConvexSettled(false);
      return;
    }
    if (!continueLoading) {
      setConvexSettled(true);
      return;
    }
    const timer = window.setTimeout(() => setConvexSettled(true), 5000);
    return () => window.clearTimeout(timer);
  }, [isLoading, continueLoading, effectiveLibrary.length]);
  const railsReady = (!isLoading || effectiveLibrary.length > 0) && convexSettled;

  const catalog = useCatalog(effectiveLibrary, processing, continueItems, search, sort, spotlightCtx);

  // Convex-backed Spotlight state (scoped per tab)
  const heroState = useQuery(api.spotlight.getState, { userId: viewerId, tab });
  const saveHeroState = useMutation(api.spotlight.saveState);
  const liveHeroId = catalog.heroPick?.id ?? null;
  const completedSet = useMemo(() => new Set(completedIds), [completedIds]);

  // Admin pin over Convex realtime (mirror of the backend spotlight.json):
  // viewers react instantly instead of waiting on the library poll. Seeded
  // once from the backend value so a fresh table converges instead of
  // wedging on empty. Seeding is admin-only server-side, so only admins
  // attempt it — viewers simply read the backend value via `lib`.
  const { token, isAdmin } = useAuth();
  const pinRow = useQuery(api.spotlight.getPin, {});
  const setPinRow = useMutation(api.spotlight.setPin);
  const pinSeeded = useRef(false);
  const libraryPin = effectiveLibrary.find((a) => a.isSpotlight)?.id ?? null;
  const lastLibraryPin = useRef<string | null | undefined>(undefined);
  const libraryPinAt = useRef(0);
  useEffect(() => {
    if (pinSeeded.current || pinRow !== null || pinRow === undefined || isLoading) return;
    if (!isAdmin || !token) return;
    pinSeeded.current = true;
    setPinRow({ assetId: libraryPin ?? undefined, authToken: token }).catch(() => undefined);
  }, [pinRow, isLoading, libraryPin, setPinRow, isAdmin, token]);
  const pinned = (() => {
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

  const heroSettled =
    railsReady && publishedMovies !== undefined && heroState !== undefined && pinRow !== undefined;

  // Synchronous session storage restoration:
  // When reloading the page (Cmd+R / F5), the active hero is read synchronously from sessionStorage.
  // This GUARANTEES that the spotlight NEVER changes on page refresh.
  // If returning from video player, do not restore the prior hero so rotation can proceed.
  const [sessionHeroId, setSessionHeroId] = useState<string | null>(() => {
    if (typeof window !== "undefined" && sessionStorage.getItem("hafflix_player_exit")) {
      return null;
    }
    return getActiveSessionHero(viewerId, tab);
  });

  // Profile switch / login boundary: clean reset behind the skeleton
  const prevViewerRef = useRef(viewerId);
  useEffect(() => {
    if (prevViewerRef.current !== viewerId) {
      clearActiveSessionHero(prevViewerRef.current, tab);
      prevViewerRef.current = viewerId;
      setSessionHeroId(null);
      setSpotReady(false);
    }
  }, [viewerId, tab]);

  // Admin pin changes: react immediately when an admin pins or unpins a title
  const prevPinnedRef = useRef(pinned);
  useEffect(() => {
    if (prevPinnedRef.current !== pinned) {
      prevPinnedRef.current = pinned;
      clearActiveSessionHero(viewerId, tab);
      setSessionHeroId(null);
      setSpotReady(false);
    }
  }, [pinned, viewerId, tab]);

  useEffect(() => {
    const isExplicitPin =
      sessionHeroId != null && (sessionHeroId === pinned || sessionHeroId === libraryPin);

    // Only clear a completed hero when an uncompleted (or explicitly pinned)
    // alternative exists; otherwise keep it so single-title/all-watched
    // catalogs never ping-pong between null and liveHeroId.
    const hasAlternativeHero = Boolean(
      (pinned && assetsById.has(pinned) && pinned !== sessionHeroId) ||
        (liveHeroId &&
          assetsById.has(liveHeroId) &&
          !completedSet.has(liveHeroId) &&
          liveHeroId !== sessionHeroId),
    );

    if (
      sessionHeroId &&
      (!assetsById.has(sessionHeroId) ||
        (!isExplicitPin && completedSet.has(sessionHeroId) && hasAlternativeHero))
    ) {
      clearActiveSessionHero(viewerId, tab);
      setSessionHeroId(null);
      return;
    }

    // STRICT REFRESH INVARIANCE:
    // If sessionHeroId is already active, valid, and not the title just exited from the player:
    // Keep it locked! NEVER rotate on page reload!
    if (
      sessionHeroId !== null &&
      assetsById.has(sessionHeroId) &&
      (!returnedFromWatchId || sessionHeroId !== returnedFromWatchId)
    ) {
      setActiveSessionHero(viewerId, tab, sessionHeroId);
      return;
    }

    if (!heroSettled) return;

    const storedId = heroState?.assetId ?? null;
    const storedValid =
      storedId != null &&
      assetsById.has(storedId) &&
      !completedSet.has(storedId) &&
      (!returnedFromWatchId || storedId !== returnedFromWatchId);

    // Stale stored hero: re-open election if a newer title arrived after heroState was saved
    let storedStale = false;
    if (storedValid && storedId) {
      const savedAt =
        typeof (heroState as { savedAt?: unknown } | null)?.savedAt === "number"
          ? (heroState as { savedAt: number }).savedAt
          : null;
      if (savedAt == null) {
        storedStale = true;
      } else {
        for (const [id, ts] of Object.entries(publishedAt)) {
          if (assetsById.has(id) && !completedSet.has(id) && ts > savedAt) {
            storedStale = true;
            break;
          }
        }
      }
    }

    let targetId: string | null = null;
    const isPinActive = Boolean(pinned && assetsById.has(pinned));
    if (isPinActive && pinned) {
      targetId = pinned;
    } else if (storedValid && !storedStale) {
      targetId = storedId;
    } else if (liveHeroId && assetsById.has(liveHeroId)) {
      targetId = liveHeroId;
    }

    if (targetId) {
      if (targetId !== sessionHeroId) {
        setSessionHeroId(targetId);
        setActiveSessionHero(viewerId, tab, targetId);
      }
      if (returnedFromWatchId) {
        setReturnedFromWatchId(null);
      }
      // Admin pins are broadcast overrides; never overwrite the viewer's personal saved hero in DB with a pin!
      if (!isPinActive && targetId !== heroState?.assetId) {
        saveHeroState({ userId: viewerId, assetId: targetId, tab }).catch(() => undefined);
      }
    }
  }, [
    heroSettled,
    sessionHeroId,
    heroState?.assetId,
    heroState?.savedAt,
    pinned,
    libraryPin,
    assetsById,
    completedSet,
    liveHeroId,
    saveHeroState,
    viewerId,
    tab,
    publishedAt,
    returnedFromWatchId,
  ]);

  const heroAsset = sessionHeroId ? (assetsById.get(sessionHeroId) ?? null) : null;
  const displayedId = heroAsset?.id ?? null;

  const handleTabChange = useCallback((next: GuideTab) => {
    setTab(next);
    writeTabToUrl(next);
    // When switching tabs, check if there's an existing cached hero for the next tab
    const cachedForNextTab = getActiveSessionHero(viewerId, next);
    setSessionHeroId(cachedForNextTab);
    setSpotReady(false);

    // Dismiss any open dialog: keeps modal state clean across tabs
    setDetailsOpen(false);
    setProgressOpen(false);
    setFailureOpen(false);
    setWatchlistOpen(false);
    setHistoryOpen(false);
    setSettingsOpen(false);
    setTasteOpen(false);
  }, [viewerId]);

  // Record the displayed billboard pick per viewer (deduped per asset
  // per day server-side). Drives that viewer's own rotation — one
  // profile's hero never affects another's.
  const displayedHeroId = sessionHeroId;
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
  const hasHeroContent = heroSettled && library.length > 0 && heroAsset != null;
  const hasShowTitles = useMemo(
    () =>
      effectiveLibrary.some((a) =>
        (a.genres ?? []).some((g) => {
          const gl = g.toLowerCase();
          return gl.includes("series") || gl.includes("tv") || gl.includes("show");
        }),
      ),
    [effectiveLibrary],
  );
  const showContinue = continueItems.some((i) => assetsById.has(i.asset_id)) && !isSearching;

  // Preparation rail jobs: show active processing jobs
  const railJobs = catalog.active;

  // Adaptive page wash: Root wash that smoothly blends the hero title's sampled hue
  // and dissolves to/from pure black (#0A0A0A) with cinematic ease-in-out.
  const heroArt =
    library.length > 0 && heroAsset
      ? (heroAsset.backdropUrl || heroAsset.posterUrl || null)
      : null;
  const clientHeroTint = useAdaptiveTint(heroArt);

  // Look up pre-extracted backdrop tint from Convex for 0ms instant bloom
  const publishedHero = useMemo(() => {
    if (!heroAsset?.id || !publishedMovies) return null;
    return publishedMovies.find((m) => m.assetId === heroAsset.id) ?? null;
  }, [heroAsset?.id, publishedMovies]);

  // Primary: If the asset has a landscape backdrop, use backdropTint from Convex (0ms latency).
  // If the asset has only a vertical poster (or no backdrop), use posterTint from Convex.
  // Fallback: client-side adaptive tint sampled from heroArt
  const heroTint = useMemo(() => {
    if (heroAsset?.backdropUrl && publishedHero?.backdropTint) {
      return publishedHero.backdropTint;
    }
    return publishedHero?.posterTint || publishedHero?.tintColor || clientHeroTint;
  }, [heroAsset?.backdropUrl, publishedHero, clientHeroTint]);

  // Seed Convex with newly extracted tint if missing from earlier pipeline runs
  useEffect(() => {
    if (!heroAsset?.id || !publishedHero || !clientHeroTint) return;
    if (heroAsset.backdropUrl) {
      if (!publishedHero.backdropTint) {
        updateMovieTintsMutation({
          assetId: heroAsset.id,
          backdropTint: clientHeroTint,
        }).catch(() => {});
      }
    } else {
      if (!publishedHero.posterTint) {
        updateMovieTintsMutation({
          assetId: heroAsset.id,
          posterTint: clientHeroTint,
        }).catch(() => {});
      }
    }
  }, [heroAsset?.id, heroAsset?.backdropUrl, publishedHero, clientHeroTint, updateMovieTintsMutation]);

  // Billboard cover: the skeleton stays mounted OVER the decoding card and
  // lifts smoothly when the card reports full reveal — skeleton → complete card
  // with no empty middle state, ever.
  const heroCoverId = heroAsset?.id ?? null;
  const [spotReady, setSpotReady] = useState(false);
  const markSpotReady = useCallback(() => {
    setSpotReady(true);
  }, []);
  const prevHeroCoverIdRef = useRef<string | null>(null);
  useEffect(() => {
    // Only reset spotReady when the hero asset ID ACTUALLY changes to a different title!
    if (heroCoverId && prevHeroCoverIdRef.current && heroCoverId !== prevHeroCoverIdRef.current) {
      setSpotReady(false);
    }
    prevHeroCoverIdRef.current = heroCoverId;
  }, [heroCoverId]);

  // Compute what color should currently be targeted:
  // - Any tab with an active spotlight hero: sampled heroTint from the published hero asset (if any)
  // - Shows tab without series content, search mode, or missing tint: null (pure black #0A0A0A)
  const targetWashColor = useMemo(() => {
    if (tab === "shows" && !hasShowTitles) {
      return null;
    }
    if (heroTint) {
      return heroTint;
    }
    return null;
  }, [tab, hasShowTitles, heroTint]);

  // Persistent wash color state: holds last valid color during fade-out to black
  // so CSS dissolves opacity cleanly to #0A0A0A without muddy color interpolation.
  // Initial state is heroTint if resolved, null (transparent) otherwise — NEVER red.
  const [washColor, setWashColor] = useState<string | null>(() => {
    if (tab === "shows" && !hasShowTitles) return null;
    return heroTint ?? null;
  });

  useEffect(() => {
    if (targetWashColor) {
      setWashColor(targetWashColor);
    }
  }, [targetWashColor]);

  // Wash is visible ONLY when:
  // 1) Not in search mode
  // 2) Published library has content, heroAsset exists, Spotlight image is fully ready/decoded,
  //    heroTint is resolved, washColor is set, and not initial loading.
  // 3) On shows tab without series content, smoothly eases out to pure page black (#0A0A0A).
  const isWashVisible = Boolean(
    !isSearching &&
      (tab !== "shows" || hasShowTitles) &&
      library.length > 0 &&
      heroAsset &&
      spotReady &&
      heroTint &&
      washColor &&
      !isLoading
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
          className="absolute inset-x-0 top-0 h-[1100px]"
          style={{
            backgroundColor: washColor ?? "transparent",
            opacity: isWashVisible ? 0.55 : 0,
            transition:
              "opacity 650ms cubic-bezier(0.4, 0, 0.2, 1), background-color 750ms cubic-bezier(0.4, 0, 0.2, 1)",
            maskImage:
              "radial-gradient(120% 90% at 50% 340px, black 0%, rgba(0,0,0,0.35) 45%, transparent 72%)",
            WebkitMaskImage:
              "radial-gradient(120% 90% at 50% 340px, black 0%, rgba(0,0,0,0.35) 45%, transparent 72%)",
          }}
        />
        <div
          className="absolute inset-x-0 top-0 h-[2200px]"
          style={{
            backgroundColor: washColor ?? "transparent",
            opacity: isWashVisible ? 0.3 : 0,
            transition:
              "opacity 650ms cubic-bezier(0.4, 0, 0.2, 1), background-color 750ms cubic-bezier(0.4, 0, 0.2, 1)",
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
        onOpenTaste={() => setTasteOpen(true)}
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
          transition={{ duration: 0.24, ease: [0.4, 0, 0.2, 1] }}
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
      ) : tab === "shows" && !hasShowTitles && !isLoading ? (
        /* Shows tab when no series in library */
        <main className="px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14 pt-28 pb-20">
          <EmptyStage
            kind="shows"
            onReset={() => handleTabChange("movies")}
          />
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
        /* Home and Movies tabs (or Shows with published series) with published titles or loading state */
        <main>
          {/* Billboard slot: hero content when ready, else skeleton while library is loading or hero unsettled */}
          {hasHeroContent && heroAsset ? (
            <div className="relative px-3 pt-[76px] sm:px-6 sm:pt-[92px] md:px-8 lg:px-10 xl:px-12">
              <Spotlight
                key={`${tab}-${heroAsset.id}`}
                asset={heroAsset}
                chips={publishedHero?.spotlightChips ?? heroAsset.spotlightChips ?? heroAsset.spotlight_chips}
                onOpenDetails={openDetails}
                onReady={markSpotReady}
              />
            </div>
          ) : (isLoading || !heroSettled || !heroAsset) ? (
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

            {tab === "home" && showContinue && (
              <ResumeRail
                items={continueItems.filter((i) => assetsById.has(i.asset_id))}
                assetsById={assetsById}
                onOpenDetails={openDetails}
                onPlay={handlePlay}
                onRestart={(asset) => void handleRestart(asset)}
                onStingerJump={(asset, at) => void handleStingerJump(asset, at)}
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
            <div className="px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14 py-10">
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

          {!isLoading && !error && library.length > 0 && catalog.genreRows.length === 0 && (
            <div className="px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14 py-10">
              <EmptyStage kind="unenriched" onReset={undefined} />
            </div>
          )}
        </main>
      )}
      </motion.div>
      </AnimatePresence>

      <PublishedModal
        asset={selectedAsset}
        isOpen={detailsOpen}
        onClose={closeDetails}
        onRestart={(asset) => void handleRestart(asset)}
        hasActiveProgress={selectedHasActiveProgress}
        stingerJump={selectedStingerJump}
        onPrepareStingerJump={(asset, at) => void persistStingerJump(asset, at)}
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
        onRestart={(asset) => void handleRestart(asset)}
        onOpenDetails={openDetails}
        assetsById={assetsById}
      />

      <UserSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />

      <TasteProfileModal
        open={tasteOpen && intelligenceEnabled}
        onClose={() => setTasteOpen(false)}
        library={effectiveLibrary}
        tasteVector={viewerTasteVector}
        completedIds={completedIds}
        continueIds={new Set((continueItems ?? []).map((i) => i.asset_id))}
        heroAsset={heroAsset}
        spotlightCtx={spotlightCtx}
        tasteLoading={historyList === undefined}
      />

      <ProcessingModal
        job={selectedJob}
        posterUrl={
          selectedJob
            ? (assetsById.get(selectedJob.assetId)?.titleTreatmentSourceUrl ??
              (selectedJob.assetId ? `/media/${selectedJob.assetId}/title-treatment-source.webp` : (selectedJob.posterUrl ?? null)))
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
