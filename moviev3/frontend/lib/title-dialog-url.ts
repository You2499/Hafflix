"use client";

/**
 * URL persistence for the title-details modal (`TitleDialog`).
 *
 * Opening a title writes `?title=<assetId>` via `history.replaceState`
 * (no navigation, no history spam, other params preserved) so a tab
 * refresh re-opens the same modal. Closing removes the param.
 * On load the id is read back; while the library is still fetching the
 * dialog renders in skeleton mode, then swaps in the real content.
 */

export const TITLE_PARAM = "title";

function safeWindow(): Window | null {
  if (typeof window === "undefined") return null;
  return window;
}

/** Read `?title=<assetId>` from the current URL. Null when absent/SSR. */
export function readTitleIdFromUrl(): string | null {
  const w = safeWindow();
  if (!w) return null;
  try {
    const raw = new URLSearchParams(w.location.search).get(TITLE_PARAM);
    if (!raw) return null;
    const id = raw.trim();
    return id ? id : null;
  } catch {
    return null;
  }
}

/**
 * Mirror the open title modal into the URL without navigating.
 * Pass null to clear the param on close. Other params are preserved.
 */
export function writeTitleIdToUrl(assetId: string | null): void {
  const w = safeWindow();
  if (!w) return;
  try {
    const url = new URL(w.location.href);
    if (assetId) {
      if (url.searchParams.get(TITLE_PARAM) === assetId) return;
      url.searchParams.set(TITLE_PARAM, assetId);
    } else {
      if (!url.searchParams.has(TITLE_PARAM)) return;
      url.searchParams.delete(TITLE_PARAM);
    }
    w.history.replaceState(null, "", url.pathname + url.search + url.hash);
  } catch {
    // Non-fatal: the modal simply won't survive a refresh.
  }
}
