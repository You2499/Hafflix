"use client";

import { useEffect, useState } from "react";
import type { LibraryAsset, ProcessingJobCard } from "@/types/v3";

/** Detects a preparing job finishing while its dialog is open. */
export function useCompletionSwap(
  processing: ProcessingJobCard[],
  library: LibraryAsset[],
  openJobId: string | null,
  isOpen: boolean,
): LibraryAsset | null {
  const [finished, setFinished] = useState<LibraryAsset | null>(null);
  const [prevJobs, setPrevJobs] = useState<Map<string, ProcessingJobCard>>(new Map());

  useEffect(() => {
    const currentIds = new Set(processing.map((j) => j.id));
    if (isOpen && openJobId && prevJobs.has(openJobId) && !currentIds.has(openJobId)) {
      const job = prevJobs.get(openJobId);
      const asset = job ? library.find((a) => a.id === job.assetId) ?? null : null;
      setFinished(asset);
    }
    setPrevJobs(new Map(processing.map((j) => [j.id, j])));
  }, [processing, library, openJobId, isOpen]);

  useEffect(() => {
    if (!isOpen) setFinished(null);
  }, [isOpen]);

  return finished;
}
