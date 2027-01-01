// Interleaved cumulative end times (ms) and video + audio budgets (KiB).
export function parseBudget(line: string): number[] | undefined {
  if (line.length > 256 * 1024) return;
  try {
    const values: unknown = JSON.parse(line);
    if (!Array.isArray(values) || !values.length || values.length > 40000 || values.length % 2) return;
    let previous = 0;
    for (let i = 0; i < values.length; i += 2) {
      const end = values[i], size = values[i + 1];
      if (!Number.isSafeInteger(end) || end <= previous || end - previous > 60000 ||
          !Number.isSafeInteger(size) || size <= 0) return;
      previous = end;
    }
    return values as number[];
  } catch {
    return;
  }
}

export interface DownloadState {
  at: number; // playhead in media seconds
  buffer: number; // contiguous media seconds
  speed: number;
  bps: number;
  latency: number; // seconds
  jitter: number;
  startup?: boolean;
}

// Check every download deadline, not just the mean bitrate. A burst may
// consume the battery, but only up to the reserve needed to avoid starvation.
export function fitsBudget(pairs: number[], state: DownloadState): boolean {
  const { at, buffer, speed, bps, latency, jitter, startup } = state;
  if (!(bps > 0 && speed > 0 && buffer >= 0 && at >= 0 && latency >= 0)) return false;
  const edge = (at + buffer) * 1000;
  let lo = 0, hi = pairs.length / 2;
  // Ignore sub-frame A/V rounding at the buffered edge.
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (pairs[2 * mid] <= edge + 45) lo = mid + 1;
    else hi = mid;
  }
  const start = 2 * lo;
  if (start >= pairs.length) return false;
  const margin = 1.12 + Math.min(0.35, Math.max(0, jitter - 0.1));
  const reserve = 0.75 + Math.min(2, 2 * jitter);
  let available = buffer / speed;
  for (let i = start; i < Math.min(start + 20, pairs.length); i += 2) {
    // Immediately after a seek only the tail of the first fragment plays.
    // For a steady link, budget the next request with 6% transfer slack,
    // peak audio and measured TTFB, then rebuild the normal reserve.
    const partial = startup && at > 0 && i === start + 2 &&
      (pairs[start] - edge) / 1000 < 3 && jitter <= 0.15;
    const transfer = latency + pairs[i + 1] * 8192 * (partial ? 1.06 : margin) / bps;
    if (i === start && startup) {
      if (transfer > 3) return false;
    } else {
      available -= transfer;
      if (!(available >= (partial ? 0.05 : reserve))) return false;
    }
    const from = i === start ? edge : pairs[i - 2];
    available += (pairs[i] - from) / (1000 * speed);
  }
  return true;
}
