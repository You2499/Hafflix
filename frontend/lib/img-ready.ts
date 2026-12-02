import { useCallback, useRef } from "react";

/**
 * Ref callback that immediately resolves already-decoded images.
 * Browsers can finish a cached decode before React attaches onLoad — the
 * load event already fired, so gated reveals (hero + treatment sync) would
 * wait forever. Seen on modal deep-link refresh where art is cache-hot.
 * Normal-path onLoad/onError props still apply; this only covers the sync
 * cache-hit window. Stable identity: attaches once per mount.
 */
export function useDecodedImgRef(onReady: () => void, onFail?: () => void) {
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  const failRef = useRef(onFail);
  failRef.current = onFail;
  // Next.js <Image> merges refs on every render, causing React to re-run
  // callback refs with the same cached <img>. Fire once per element/src so
  // callers that trigger setState in onReady/onFail cannot loop.
  const handledKeyRef = useRef<string | null>(null);
  return useCallback((el: HTMLImageElement | null) => {
    if (!el || !el.complete) return;
    const key = el.currentSrc || el.getAttribute("src") || el.src;
    if (handledKeyRef.current === key) return;
    handledKeyRef.current = key;
    if (el.naturalWidth > 0) readyRef.current();
    else failRef.current?.();
  }, []);
}
