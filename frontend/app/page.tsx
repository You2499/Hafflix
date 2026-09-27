"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Masthead } from "@/components/screenroom/Masthead";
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
import { useContinueWatching, ContinueItem } from "@/hooks/useContinueWatching";
import { useCatalog } from "@/hooks/useCatalog";
import { useDialogReturn } from "@/hooks/useDialogReturn";
import { useCompletionSwap } from "@/hooks/useCompletionSwap";
import { getViewerId } from "@/core/playback/watchState";
import { usePlayTitle } from "@/lib/watch-handoff";
import { readTitleIdFromUrl, writeTitleIdToUrl } from "@/lib/title-dialog-url";
import type { CatalogSort } from "@/lib/catalog-selectors";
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

export default function HafflixPage() {
  const { library, processing, isLoading, error, reload } = useLibraryData();
  const [search, setSearch] = useState("");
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

  const catalog = useCatalog(library, processing, continueItems, search, sort);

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
    if (remaining < 3600) return `Resume · ${Math.round(remaining / 60)} min left`;
    return `Resume · ${Math.floor(remaining / 3600)} h ${Math.round((remaining % 3600) / 60)} min left`;
  }, [continueItems]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 8000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const isSearching = search.trim().length > 0;
  const heroAsset = catalog.heroPick;
  const processingHero = !heroAsset ? catalog.processingHero : null;
  const showHero = (heroAsset != null || processingHero != null) && !isSearching;
  const showContinue = continueItems.length > 0 && !isSearching;

  // If a processing job is featured as the Hero billboard, don't duplicate it in the PreparationRail
  const railJobs = processingHero
    ? catalog.active.filter((j) => j.id !== processingHero.id)
    : catalog.active;

  return (
    <div className="min-h-screen bg-[#0A0A0A] font-sans text-white">
      <Masthead
        searchQuery={search}
        onSearchChange={setSearch}
        onOpenWatchlist={() => setWatchlistOpen(true)}
        onOpenHistory={() => setHistoryOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {/* Content fades in exactly once on mount — never remounts, so data
          arriving later swaps skeleton to content in place with zero
          opacity restarts. Rails still paint atomically via railsReady
          below. Overlays (modals, toast) live outside so data refreshes
          never remount them. */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.3, ease: EASE }}
      >
      {isLoading && !catalog.heroPick && !catalog.processingHero ? (
        <SpotlightSkeleton />
      ) : showHero ? (
        heroAsset ? (
          <Spotlight asset={heroAsset} onOpenDetails={openDetails} />
        ) : processingHero ? (
          <Spotlight job={processingHero} onOpenJob={openProgress} />
        ) : null
      ) : null}

      {!isSearching && (
        <div className="relative z-20 pb-20">
          {(railJobs.length > 0 || catalog.failed.length > 0) && (
            <PreparationRail
              jobs={railJobs}
              failed={catalog.failed}
              onOpenJob={openProgress}
              onOpenFailed={openFailure}
            />
          )}

          {showContinue && (
            <ResumeRail
              items={continueItems}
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
      )}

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
      ) : (
        <>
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
          {!isLoading && !error && library.length === 0 && !processingHero && (
            <main className="px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14 py-10">
              <EmptyStage
                kind={catalog.active.length > 0 ? "preparing" : "library"}
                onReset={undefined}
              />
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

      <PublishedModal
        asset={selectedAsset}
        isOpen={detailsOpen}
        onClose={closeDetails}
        resumeLabel={selectedAsset ? resumeFor(selectedAsset) : null}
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
        posterUrl={selectedJob ? assetsById.get(selectedJob.assetId)?.posterUrl ?? selectedJob.posterUrl ?? null : null}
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
