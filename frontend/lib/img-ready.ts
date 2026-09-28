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
  return useCallback((el: HTMLImageElement | null) => {
    if (!el || !el.complete) return;
    if (el.naturalWidth > 0) readyRef.current();
    else failRef.current?.();
  }, []);
}
