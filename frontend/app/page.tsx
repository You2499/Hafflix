// frontend/app/page.tsx
"use client";

import React, { useEffect, useState, useCallback } from "react";
import { CinemaPlayer } from "@/components/CinemaPlayer";
import { CinemaStandby } from "@/components/CinemaStandby";
import { ChunkErrorBoundary } from "@/components/ChunkErrorBoundary";
import { MediaMetadata } from "@/types/cinema";
import { subscribeMediaUpdated } from "@/lib/media-sync";

export default function Home() {
  const [mediaList, setMediaList] = useState<MediaMetadata[]>([]);
  const [selectedMedia, setSelectedMedia] = useState<MediaMetadata | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const fetchMedia = useCallback(() => {
    fetch("/api/media/list")
      .then((res) => (res.ok ? res.json() : []))
      .then((items: MediaMetadata[]) => {
        setMediaList(items);
        if (items && items.length > 0) {
          setSelectedMedia(items[0]);
        } else {
          setSelectedMedia(null);
        }
      })
      .catch(() => {
        setSelectedMedia(null);
      })
      .finally(() => {
        setIsLoading(false);
      });
  }, []);

  useEffect(() => {
    fetchMedia();

    const unsubscribe = subscribeMediaUpdated(() => {
      fetchMedia();
    });

    return () => {
      unsubscribe();
    };
  }, [fetchMedia]);

  if (isLoading || !selectedMedia) {
    return <CinemaStandby />;
  }

  return (
    <ChunkErrorBoundary key={selectedMedia.id}>
      <CinemaPlayer media={selectedMedia} />
    </ChunkErrorBoundary>
  );
}
