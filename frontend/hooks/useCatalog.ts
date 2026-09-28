"use client";

import { useMemo } from "react";
import type { LibraryAsset, ProcessingJobCard } from "@/types/v3";
import type { ContinueItem } from "@/hooks/useContinueWatching";
import {
  activeJobs,
  failedJobs,
  filterTitles,
  groupTitlesByGenre,
  pickProcessingSpotlight,
  pickSpotlight,
  sortTitles,
  type GenreRow,
  type SpotlightContext,
} from "@/lib/catalog-selectors";
import type { CatalogSort } from "@/lib/catalog-selectors";

interface CatalogResult {
  visible: LibraryAsset[];
  counts: { total: number };
  heroPick: LibraryAsset | null;
  processingHero: ProcessingJobCard | null;
  active: ProcessingJobCard[];
  failed: ProcessingJobCard[];
  genreRows: GenreRow[];
}

/**
 * Pure derivation of everything the catalog renders. useMemo, not
 * state+effect — nothing to loop, recomputes only when inputs change.
 */
export function useCatalog(
  library: LibraryAsset[],
  processing: ProcessingJobCard[],
  continueItems: ContinueItem[],
  search: string,
  sort: CatalogSort,
  spotlightCtx: SpotlightContext = {},
): CatalogResult {
  return useMemo(() => {
    const continueIds = new Set(continueItems.map((i) => i.asset_id));
    const filtered = filterTitles(library, search, "all", [], continueIds);
    return {
      visible: sortTitles(filtered, sort),
      counts: { total: filtered.length },
      heroPick: pickSpotlight(library, continueIds, search, "all", spotlightCtx),
      processingHero: pickProcessingSpotlight(processing, search, "all"),
      active: activeJobs(processing),
      failed: failedJobs(processing),
      genreRows: groupTitlesByGenre(library, sort),
    };
  }, [library, processing, continueItems, search, sort, spotlightCtx]);
}
