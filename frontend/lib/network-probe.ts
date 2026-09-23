/**
 * Title-level bandwidth pre-probe.
 *
 * While the details modal is open, quietly measures real throughput
 * against this title's own segments so the player opens on the right
 * rung instantly instead of discovering bandwidth after first frame.
 * Closing the modal abandons nothing — the result simply lives in a
 * short-TTL cache the player consults at attach time.
 */

import { fetchWithTimeout } from "./api-client";

interface ProbeResult {
  bps: number;
  at: number;
}

const CACHE_TTL_MS = 120_000;
// Each probe hop is bounded: measurement is best-effort and must never burn
// the user's click-to-play activation window behind a hung connection.
const PROBE_HOP_TIMEOUT_MS = 6000;

const cache = new Map<string, ProbeResult>();

export function getProbedBandwidth(assetId: string): number | null {
  const hit = cache.get(assetId);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(assetId);
    return null;
  }
  return hit.bps;
}

function parseBandwidth(masterText: string): Array<{ uri: string; bw: number }> {
  const lines = masterText.split(/\r?\n/);
  const out: Array<{ uri: string; bw: number }> = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    const bw = line.match(/AVERAGE-BANDWIDTH=(\d+)|BANDWIDTH=(\d+)/);
    if (line.startsWith("#EXT-X-STREAM-INF:") && bw) {
      for (let j = i + 1; j < lines.length; j += 1) {
        const next = lines[j].trim();
        if (!next || next.startsWith("#")) continue;
        out.push({ uri: next, bw: Number(bw[1] ?? bw[2]) });
        break;
      }
    }
  }
  return out.sort((a, b) => a.bw - b.bw);
}

/** Measure mid-rung segment throughput for a title. Never throws. */
export async function probeTitleBandwidth(assetId: string): Promise<void> {
  try {
    if (getProbedBandwidth(assetId) != null) return;
    const meta = await fetchWithTimeout(
      `/api/v3/playback/${encodeURIComponent(assetId)}`,
      { cache: "no-store" },
      PROBE_HOP_TIMEOUT_MS,
    );
    if (!meta.ok) return;
    const source = (await meta.json()) as { masterManifestUrl?: string };
    if (!source.masterManifestUrl) return;

    const masterUrl = new URL(source.masterManifestUrl, window.location.origin).toString();
    const masterRes = await fetchWithTimeout(masterUrl, { cache: "no-store" }, PROBE_HOP_TIMEOUT_MS);
    if (!masterRes.ok) return;
    const variants = parseBandwidth(await masterRes.text());
    if (variants.length === 0) return;
    const mid = variants[Math.floor(variants.length / 2)];

    const playlistUrl = new URL(mid.uri, masterUrl).toString();
    const playlistRes = await fetchWithTimeout(
      playlistUrl,
      { cache: "no-store" },
      PROBE_HOP_TIMEOUT_MS,
    );
    if (!playlistRes.ok) return;
    const playlistText = await playlistRes.text();
    const segmentLine = playlistText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith("#"));
    if (!segmentLine) return;
    const segmentUrl = new URL(segmentLine, playlistUrl).toString();

    const started = performance.now();
    const segRes = await fetchWithTimeout(
      segmentUrl,
      { cache: "no-store" },
      PROBE_HOP_TIMEOUT_MS,
    );
    if (!segRes.ok) return;
    const bytes = (await segRes.arrayBuffer()).byteLength;
    const seconds = Math.max(0.05, (performance.now() - started) / 1000);
    const bps = (bytes * 8) / seconds;
    if (bps > 0 && Number.isFinite(bps)) {
      cache.set(assetId, { bps, at: Date.now() });
    }
  } catch {
    // Measurement is best-effort; the player falls back to its own probe.
  }
}
