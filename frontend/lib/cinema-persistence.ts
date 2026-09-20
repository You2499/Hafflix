// frontend/lib/cinema-persistence.ts
"use client";

/**
 * Persistence helpers for cinema player state across tab refreshes.
 *
 * - Debug modal open state is synced to the URL (`?debug=1`) via
 *   `history.replaceState` so a refresh re-opens the modal without
 *   adding history entries or triggering a Next.js navigation.
 * - Playback position is persisted per-media to `localStorage` and
 *   mirrored to the URL (`?t=<seconds>`) so refresh resumes from the
 *   same point. URL takes precedence on load (deep-linkable), with
 *   localStorage as the durable fallback.
 */

export const DEBUG_PARAM = "debug";
export const TIME_PARAM = "t";

export function getResumeStorageKey(mediaId: string): string {
  return `hafflix:resume:${mediaId}`;
}

function safeWindow(): Window | null {
  if (typeof window === "undefined") return null;
  return window;
}

/** Read `?debug=1` from the current URL. Safe for SSR (returns false). */
export function readDebugModalFromUrl(): boolean {
  const w = safeWindow();
  if (!w) return false;
  try {
    const params = new URLSearchParams(w.location.search);
    return params.get(DEBUG_PARAM) === "1";
  } catch {
    return false;
  }
}

/**
 * Sync debug modal state to the URL without navigation.
 * Preserves all other query params (e.g. `t`).
 */
export function writeDebugModalToUrl(isOpen: boolean): void {
  const w = safeWindow();
  if (!w) return;
  try {
    const url = new URL(w.location.href);
    if (isOpen) {
      if (url.searchParams.get(DEBUG_PARAM) === "1") return;
      url.searchParams.set(DEBUG_PARAM, "1");
    } else {
      if (!url.searchParams.has(DEBUG_PARAM)) return;
      url.searchParams.delete(DEBUG_PARAM);
    }
    w.history.replaceState(null, "", url.pathname + url.search + url.hash);
  } catch {
    // Non-fatal: modal state simply won't survive refresh.
  }
}

/** Read `?t=<seconds>` from the current URL. Returns NaN when absent/invalid. */
export function readTimeFromUrl(): number {
  const w = safeWindow();
  if (!w) return NaN;
  try {
    const params = new URLSearchParams(w.location.search);
    const raw = params.get(TIME_PARAM);
    if (raw == null || raw === "") return NaN;
    const parsed = parseFloat(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : NaN;
  } catch {
    return NaN;
  }
}

/** Mirror playback time into `?t=` without navigation. Throttle callers to ~2s. */
export function writeTimeToUrl(timeSec: number): void {
  const w = safeWindow();
  if (!w) return;
  try {
    if (!Number.isFinite(timeSec) || timeSec < 1) return;
    const url = new URL(w.location.href);
    const next = timeSec.toFixed(1);
    if (url.searchParams.get(TIME_PARAM) === next) return;
    url.searchParams.set(TIME_PARAM, next);
    w.history.replaceState(null, "", url.pathname + url.search + url.hash);
  } catch {
    // Ignore URL sync failures; localStorage remains the source of truth.
  }
}

export function removeTimeFromUrl(): void {
  const w = safeWindow();
  if (!w) return;
  try {
    const url = new URL(w.location.href);
    if (!url.searchParams.has(TIME_PARAM)) return;
    url.searchParams.delete(TIME_PARAM);
    w.history.replaceState(null, "", url.pathname + url.search + url.hash);
  } catch {
    // Ignore.
  }
}

/**
 * Resolve the saved position for a media item.
 * Precedence: `?t=` URL param first, then localStorage.
 * Returns 0 when nothing usable is stored.
 */
export function readSavedPosition(mediaId: string | undefined): number {
  if (!mediaId) {
    const fromUrl = readTimeFromUrl();
    return Number.isFinite(fromUrl) ? fromUrl : 0;
  }
  const fromUrl = readTimeFromUrl();
  if (Number.isFinite(fromUrl) && fromUrl > 0) return fromUrl;
  const w = safeWindow();
  if (!w) return 0;
  try {
    const raw = w.localStorage.getItem(getResumeStorageKey(mediaId));
    if (raw == null) return 0;
    const parsed = parseFloat(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

/** Persist position to localStorage and mirror to `?t=`. */
export function savePosition(mediaId: string | undefined, timeSec: number): void {
  if (!Number.isFinite(timeSec) || timeSec < 0) return;
  if (mediaId) {
    try {
      safeWindow()?.localStorage.setItem(
        getResumeStorageKey(mediaId),
        timeSec.toFixed(1)
      );
    } catch {
      // Storage may be unavailable (private mode); URL mirror still helps.
    }
  }
  writeTimeToUrl(timeSec);
}

/** Clear saved position (e.g. on video end). Removes localStorage + `?t=`. */
export function clearSavedPosition(mediaId: string | undefined): void {
  if (mediaId) {
    try {
      safeWindow()?.localStorage.removeItem(getResumeStorageKey(mediaId));
    } catch {
      // Ignore.
    }
  }
  removeTimeFromUrl();
}

/**
 * Validate a saved time against a known duration.
 * Returns the clamped restore point, or 0 when restore should be skipped
 * (too early to matter, or so close to the end the title should restart).
 */
export function clampRestoreTime(saved: number, duration: number): number {
  if (!Number.isFinite(saved) || saved < 2) return 0;
  if (Number.isFinite(duration) && duration > 0) {
    // Discard saves within the last 10s (credits / already finished).
    if (saved > duration - 10) return 0;
    return Math.min(saved, Math.max(0, duration - 1));
  }
  return saved;
}

export function formatResumeLabel(timeSec: number): string {
  const total = Math.max(0, Math.floor(timeSec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}
