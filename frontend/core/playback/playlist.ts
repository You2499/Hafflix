import { parseBudget } from "./segmentBudget";

export type ParsedVariant = {
  uri: string;
  budget?: number[];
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
  const budgets = new Map<string, number[]>();
  for (const line of lines) {
    if (!line.startsWith("#VOD-BUDGET:")) continue;
    const [, uri, data] = line.split(":", 3);
    const budget = data && parseBudget(data);
    if (uri && budget) budgets.set(uri, budget);
  }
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
      ...(budgets.has(uri) && { budget: budgets.get(uri) }),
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
  const values = getRecentResourceSegmentSamples().sort((a, b) => a - b);
  if (!values.length) return null;
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

type SegmentSample = { bps: number; at: number };
const recentObserverSamples: SegmentSample[] = [];
let lastSegment: SegmentSample | null = null;
let observerStarted = false;

function segmentSample(entry: PerformanceResourceTiming): SegmentSample | null {
  const path = entry.name.split(/[?#]/, 1)[0];
  if (!/\.(?:m4s|ts|mp4|cmfv)$/i.test(path) || /\/(?:init[.-]|audio[/-])/i.test(path)) return null;
  // A cache hit can have a full encodedBodySize with zero transferred bytes.
  const bytes = entry.encodedBodySize || entry.transferSize;
  const elapsed = entry.responseEnd - entry.responseStart;
  const age = performance.now() - entry.responseEnd;
  if (!(entry.transferSize > 0 && bytes >= 128 * 1024 && entry.responseStart > 0 &&
        elapsed >= 20 && age >= 0 && age < 30_000)) return null;
  return { bps: (bytes * 8000) / elapsed, at: Date.now() - age };
}

export function getRecentResourceSegmentSamples(): number[] {
  startSegmentObserver();
  const recent = recentObserverSamples.filter((sample) => Date.now() - sample.at < 30_000);
  if (recent.length) return recent.map((sample) => sample.bps);
  const values: number[] = [];
  try {
    const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    for (let i = entries.length - 1; i >= Math.max(0, entries.length - 128) && values.length < 8; i--) {
      const sample = segmentSample(entries[i]);
      if (sample) values.push(sample.bps);
    }
  } catch {
    // Resource timing can be unavailable in private browsing.
  }
  return values;
}

function startSegmentObserver(): void {
  if (observerStarted || typeof PerformanceObserver === "undefined") return;
  observerStarted = true;
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const sample = segmentSample(entry as PerformanceResourceTiming);
        if (!sample) continue;
        lastSegment = sample;
        recentObserverSamples.push(sample);
        if (recentObserverSamples.length > 8) recentObserverSamples.shift();
      }
    });
    observer.observe({ type: "resource", buffered: false });
  } catch {
    // Callers can still read the performance timeline.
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
