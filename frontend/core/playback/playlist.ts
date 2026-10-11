export type ParsedVariant = {
  uri: string;
  bandwidth: number;
  averageBandwidth: number | null;
  width: number | null;
  height: number | null;
  codecs: string | null;
  frameRate: number | null;
  videoRange: string | null;
  supplementalCodecs: string | null;
  name: string | null;
};

function resolveUrl(uri: string, baseUrl: string): string {
  try {
    return new URL(uri, baseUrl).toString();
  } catch {
    if (uri.startsWith("/")) return uri;
    const trimmed = baseUrl.replace(/[^/]+$/, "");
    return `${trimmed}${uri}`;
  }
}

function parseAttributes(line: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const payload = line.replace(/^#EXT-X-STREAM-INF:/i, "");
  const regex = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(payload)) !== null) {
    attrs[match[1].toUpperCase()] = match[2].replace(/^"|"$/g, "");
  }
  return attrs;
}

export function parseMasterPlaylist(text: string, baseUrl: string): ParsedVariant[] {
  const lines = text.split(/\r?\n/);
  const variants: ParsedVariant[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
    const attrs = parseAttributes(line);
    let uri = "";
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j].trim();
      if (!next || next.startsWith("#")) continue;
      uri = next;
      break;
    }
    if (!uri) continue;
    const resolution = attrs.RESOLUTION?.split("x") ?? [];
    const width = resolution[0] ? Number(resolution[0]) : null;
    const height = resolution[1] ? Number(resolution[1]) : null;
    const bandwidth = Number(attrs.BANDWIDTH || 0);
    variants.push({
      uri: resolveUrl(uri, baseUrl),
      bandwidth,
      averageBandwidth: attrs["AVERAGE-BANDWIDTH"]
        ? Number(attrs["AVERAGE-BANDWIDTH"])
        : null,
      width: Number.isFinite(width) ? width : null,
      height: Number.isFinite(height) ? height : null,
      codecs: attrs.CODECS ?? null,
      frameRate: attrs["FRAME-RATE"] ? Number(attrs["FRAME-RATE"]) : null,
      videoRange: attrs["VIDEO-RANGE"] ?? null,
      supplementalCodecs: attrs["SUPPLEMENTAL-CODECS"] ?? null,
      name: attrs.NAME ?? (height ? `${height}p` : null),
    });
  }
  return variants.sort((a, b) => a.bandwidth - b.bandwidth);
}

export function matchVariant(
  variants: ParsedVariant[],
  width: number,
  height: number,
): ParsedVariant | null {
  if (!variants.length || width <= 0 || height <= 0) return null;
  const exact = variants.find((item) => item.width === width && item.height === height);
  if (exact) return exact;
  return variants.reduce((best, item) => {
    const itemDelta = Math.abs((item.height ?? 0) - height) + Math.abs((item.width ?? 0) - width);
    const bestDelta = Math.abs((best.height ?? 0) - height) + Math.abs((best.width ?? 0) - width);
    return itemDelta < bestDelta ? item : best;
  });
}

export function estimateResourceBandwidthBps(): number | null {
  if (typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") {
    return null;
  }
  // Sweep the timing buffer before it fossilizes: past ~500 entries the
  // scan costs more and the oldest samples are stale history anyway.
  // (hls.js uses its own loader stats, never this buffer — safe to clear.)
  try {
    const perf = performance as Performance & { clearResourceTimings?: () => void };
    if (typeof perf.clearResourceTimings === "function") {
      if (performance.getEntriesByType("resource").length > 500) {
        perf.clearResourceTimings();
      }
    }
  } catch {
    // ignore — estimation proceeds on whatever is buffered
  }
  const samples = getRecentResourceSegmentSamples();
  if (!samples.length) return null;
  return samples.reduce((sum, value) => sum + value, 0) / samples.length;
}

const recentObserverSamples: number[] = [];

/**
 * Returns recent segment throughput bps samples (up to 8 samples) from
 * resource timings or observer. Used for goodput and jitter calculations.
 */
export function getRecentResourceSegmentSamples(): number[] {
  const samples: number[] = [];
  try {
    if (typeof performance !== "undefined" && typeof performance.getEntriesByType === "function") {
      const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
      for (let i = entries.length - 1; i >= 0 && samples.length < 8; i -= 1) {
        const name = entries[i].name.toLowerCase();
        if (
          !name.includes(".m4s") &&
          !name.includes(".ts") &&
          !name.includes(".mp4") &&
          !name.includes(".cmfv")
        ) {
          continue;
        }
        const entry = entries[i];
        const bytes = entry.transferSize || entry.encodedBodySize;
        const seconds =
          entry.responseStart > 0 && entry.responseEnd > entry.responseStart
            ? (entry.responseEnd - entry.responseStart) / 1000
            : entry.duration / 1000;
        if (!bytes || seconds <= 0.02) continue;
        const bps = (bytes * 8) / seconds;
        if (bps > 0 && Number.isFinite(bps)) samples.push(bps);
      }
    }
  } catch {
    // ignore
  }
  if (!samples.length && recentObserverSamples.length) {
    return [...recentObserverSamples];
  }
  return samples;
}

type SegmentSample = { bps: number; at: number };

let lastSegment: SegmentSample | null = null;
let observerStarted = false;

function startSegmentObserver(): void {
  if (observerStarted) return;
  observerStarted = true;
  try {
    if (typeof PerformanceObserver === "undefined") return;
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const resource = entry as PerformanceResourceTiming;
        if (!resource || typeof resource.name !== "string") continue;
        const name = resource.name.toLowerCase();
        const isSegment =
          name.includes(".m4s") ||
          name.includes(".ts") ||
          name.includes(".mp4") ||
          name.includes(".cmfv");
        if (!isSegment) continue;
        const bytes = resource.transferSize || resource.encodedBodySize;
        // Same TTFB-excluded semantics as the scan path above — the two
        // estimators must agree or ABR oscillates between them.
        const seconds =
          resource.responseStart > 0 && resource.responseEnd > resource.responseStart
            ? (resource.responseEnd - resource.responseStart) / 1000
            : resource.duration / 1000;
        if (bytes && seconds > 0.02) {
          const bps = (bytes * 8) / seconds;
          if (bps > 0 && Number.isFinite(bps)) {
            lastSegment = { bps, at: Date.now() };
            recentObserverSamples.push(bps);
            if (recentObserverSamples.length > 8) {
              recentObserverSamples.shift();
            }
            try {
              import("../../lib/network-probe").then(({ saveRecentBandwidth }) => {
                saveRecentBandwidth(bps);
              }).catch(() => {});
            } catch {
              // ignore
            }
          }
        }
      }
    });
    observer.observe({ type: "resource", buffered: false });
  } catch {
    // PerformanceObserver unavailable — callers fall back to entry scans.
  }
}

/**
 * Newest single-segment throughput, identical semantics on every engine
 * (native HLS, hls.js, Firefox, Chrome, Safari). This is the per-scene
 * number: each finished segment reports what IT cost.
 */
export function getLastSegmentBitrate(): number | null {
  startSegmentObserver();
  if (lastSegment && Date.now() - lastSegment.at < 30_000) return lastSegment.bps;
  return estimateResourceBandwidthBps();
}

/**
 * Age of the newest finished segment (ms since its resource timing fired).
 * Null when no segment has completed in the last 30s (idle/paused/buffer-full).
 * Lets native HLS show the same "Frag age" freshness signal hls.js gets
 * from FRAG_BUFFERED, without any engine-specific plumbing.
 */
export function getLastSegmentAgeMs(): number | null {
  startSegmentObserver();
  if (lastSegment && Date.now() - lastSegment.at < 30_000) {
    return Date.now() - lastSegment.at;
  }
  return null;
}
