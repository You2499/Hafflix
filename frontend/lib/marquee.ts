/**
 * Build staggered marquee tracks that loop seamlessly without adjacent duplicate cards.
 */

export interface MarqueeTrackDef {
  id: string;
  offset: number;
  className: string;
}

export interface MarqueeTrack<T> {
  id: string;
  className: string;
  items: T[];
}

export function buildMarqueeTracks<T>(
  movies: T[],
  tracksDef: MarqueeTrackDef[],
  minCards = 10,
): MarqueeTrack<T>[] {
  if (movies.length === 0) {
    return tracksDef.map((t) => ({
      id: t.id,
      className: t.className,
      items: [],
    }));
  }

  const n = movies.length;
  // Repeat the full cycle of movies so each copy has at least minCards to fill wide viewports.
  // Crucial: we ALWAYS repeat whole cycles (never slice mid-cycle), so adjacent duplicates
  // are mathematically impossible within the track or across copy seams.
  const cycles = Math.max(1, Math.ceil(minCards / n));
  const baseList: T[] = [];
  for (let c = 0; c < cycles; c++) {
    baseList.push(...movies);
  }

  // Stagger each row so adjacent rows don't start with the same movie.
  // For n >= 5, step by 2 (e.g. 0, 2, 4, 1, 3); for smaller catalogs, step by 1.
  const step = n >= 5 ? 2 : 1;

  return tracksDef.map((t, idx) => {
    const offset = (idx * step) % n;
    return {
      id: t.id,
      className: t.className,
      items: [...baseList.slice(offset), ...baseList.slice(0, offset)],
    };
  });
}
