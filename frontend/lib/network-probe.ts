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

const BANDWIDTH_STORAGE_KEY = "hafflix_recent_bandwidth_bps";
const BANDWIDTH_STORAGE_TS_KEY = "hafflix_recent_bandwidth_ts";
const SESSION_BANDWIDTH_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

let memoryBandwidth: { bps: number; at: number } | null = null;

export function saveRecentBandwidth(bps: number): void {
  if (!bps || bps <= 0 || !Number.isFinite(bps)) return;
  memoryBandwidth = { bps, at: Date.now() };
  if (typeof window !== "undefined" && typeof sessionStorage !== "undefined") {
    try {
      sessionStorage.setItem(BANDWIDTH_STORAGE_KEY, String(Math.round(bps)));
      sessionStorage.setItem(BANDWIDTH_STORAGE_TS_KEY, String(Date.now()));
    } catch {
      // sessionStorage might be restricted or full
    }
  }
}

export function getRecentBandwidth(): number | null {
  if (typeof window !== "undefined" && typeof sessionStorage !== "undefined") {
    try {
      const saved = sessionStorage.getItem(BANDWIDTH_STORAGE_KEY);
      const ts = sessionStorage.getItem(BANDWIDTH_STORAGE_TS_KEY);
      if (saved && ts) {
        const age = Date.now() - Number(ts);
        if (age <= SESSION_BANDWIDTH_TTL_MS) {
          const bps = Number(saved);
          if (bps > 0 && Number.isFinite(bps)) return bps;
        }
      }
    } catch {
      // ignore
    }
  }
  if (memoryBandwidth) {
    if (Date.now() - memoryBandwidth.at <= SESSION_BANDWIDTH_TTL_MS) {
      return memoryBandwidth.bps;
    }
  }
  return null;
}

export function resetRecentBandwidthForTesting(): void {
  memoryBandwidth = null;
  if (typeof sessionStorage !== "undefined") {
    try {
      sessionStorage.removeItem(BANDWIDTH_STORAGE_KEY);
      sessionStorage.removeItem(BANDWIDTH_STORAGE_TS_KEY);
    } catch {
      // ignore
    }
  }
}

const cache = new Map<string, ProbeResult>();

export function getProbedBandwidth(assetId: string): number | null {
  const hit = cache.get(assetId);
  if (hit) {
    if (Date.now() - hit.at <= CACHE_TTL_MS) {
      return hit.bps;
    }
    cache.delete(assetId);
  }
  return getRecentBandwidth();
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

/** Measure mid-rung segment throughput for a title using a lightweight ~512KB Range probe. Never throws. */
export async function probeTitleBandwidth(assetId: string, ticket?: string): Promise<void> {
  try {
    if (getProbedBandwidth(assetId) != null) return;
    const resolvedTicket =
      ticket ??
      (() => {
        try {
          if (typeof sessionStorage !== "undefined") {
            return sessionStorage.getItem(`hafflix_ticket_${assetId}`) ?? undefined;
          }
        } catch {
          // ignore
        }
        return undefined;
      })();
    if (!resolvedTicket) return;
    const authHeaders: Record<string, string> = {
      Authorization: `Bearer ${resolvedTicket}`,
      "x-playback-ticket": resolvedTicket,
    };
    const meta = await fetchWithTimeout(
      `/api/v3/playback/${encodeURIComponent(assetId)}`,
      { cache: "no-store", credentials: "include", headers: authHeaders },
      PROBE_HOP_TIMEOUT_MS,
    );
    if (!meta.ok) return;
    const source = (await meta.json()) as { masterManifestUrl?: string };
    if (!source.masterManifestUrl) return;
    const origin =
      typeof window !== "undefined" && window.location?.origin
        ? window.location.origin
        : "http://localhost:3000";
    const masterUrl = new URL(source.masterManifestUrl, origin).toString();
    const masterRes = await fetchWithTimeout(
      masterUrl,
      { cache: "no-store", credentials: "include", headers: authHeaders },
      PROBE_HOP_TIMEOUT_MS,
    );
    if (!masterRes.ok) return;
    const variants = parseBandwidth(await masterRes.text());
    if (variants.length === 0) return;
    // With 3-rung HEVC ladder (1080p, 1440p, 2160p), index 1 is the 1440p QHD sweet spot
    const mid = variants[Math.floor(variants.length / 2)];

    const playlistUrl = new URL(mid.uri, masterUrl).toString();
    const playlistRes = await fetchWithTimeout(
      playlistUrl,
      { cache: "no-store", credentials: "include", headers: authHeaders },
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

    // Fast ~512KB Range request to measure real goodput without downloading a full 6MB chunk
    const started = performance.now();
    const segRes = await fetchWithTimeout(
      segmentUrl,
      {
        cache: "no-store",
        credentials: "include",
        headers: {
          ...authHeaders,
          Range: "bytes=0-524287",
        },
      },
      PROBE_HOP_TIMEOUT_MS,
    );
    if (!segRes.ok && segRes.status !== 206) return;
    const bytes = (await segRes.arrayBuffer()).byteLength;
    if (bytes < 16 * 1024) return;
    const seconds = Math.max(0.05, (performance.now() - started) / 1000);
    const bps = (bytes * 8) / seconds;
    if (bps > 0 && Number.isFinite(bps)) {
      cache.set(assetId, { bps, at: Date.now() });
      saveRecentBandwidth(bps);
    }
  } catch {
    // Measurement is best-effort; the player falls back to its own probe.
  }
}
