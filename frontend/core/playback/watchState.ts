import { fetchWithTimeout } from "../../lib/api-client";

const USER_ID_KEY = "cinema-v3:user-id";

export type WatchProgress = {
  asset_id: string;
  position_seconds: number;
  duration_seconds: number;
  completed: boolean;
  updated_at: string;
};

function randomId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function getViewerId(): string {
  if (typeof window === "undefined") return "ssr-placeholder";
  // Prefer the authenticated session userId if available (sessionStorage first, fallback to localStorage)
  try {
    const session =
      window.sessionStorage.getItem("hafflix:session") ||
      window.localStorage.getItem("hafflix:session");
    if (session) {
      const parsed = JSON.parse(session);
      if (parsed.userId) return parsed.userId;
    }
  } catch {
    // Fall through to legacy ID
  }
  const existing =
    window.sessionStorage.getItem(USER_ID_KEY) ||
    window.localStorage.getItem(USER_ID_KEY);
  if (existing) return existing;
  const created = randomId();
  try {
    window.sessionStorage.setItem(USER_ID_KEY, created);
  } catch {
    // Ignore
  }
  return created;
}

export function createPlaybackSessionId(): string {
  return randomId();
}

export async function fetchWatchProgress(assetId: string): Promise<WatchProgress | null> {
  // Bounded: progress hydration must never wedge playback startup behind a
  // hung connection. Callers treat rejection as "no resume".
  const response = await fetchWithTimeout(
    `/api/v3/watch/${encodeURIComponent(assetId)}`,
    {
      headers: { "X-User-ID": getViewerId() },
      cache: "no-store",
    },
    8000,
  );
  if (!response.ok) throw new Error(`watch progress read failed: ${response.status}`);
  return response.json() as Promise<WatchProgress>;
}

export async function saveWatchProgress(
  assetId: string,
  positionSeconds: number,
  durationSeconds: number,
  completed = false,
): Promise<void> {
  const response = await fetch(`/api/v3/watch/${encodeURIComponent(assetId)}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-User-ID": getViewerId(),
    },
    body: JSON.stringify({
      position_seconds: Math.max(0, positionSeconds),
      duration_seconds: Math.max(0.001, durationSeconds),
      completed,
    }),
    keepalive: true,
  });
  if (!response.ok) throw new Error(`watch progress write failed: ${response.status}`);
}

export async function recordPlaybackTelemetry(
  assetId: string,
  sessionId: string,
  event: string,
  positionSeconds: number | null,
  payload: Record<string, unknown> = {},
): Promise<void> {
  const response = await fetch(`/api/v3/watch/${encodeURIComponent(assetId)}/telemetry`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-User-ID": getViewerId(),
    },
    body: JSON.stringify({
      session_id: sessionId,
      event,
      position_seconds: positionSeconds,
      payload,
    }),
    keepalive: true,
  });
  if (!response.ok) throw new Error(`watch telemetry write failed: ${response.status}`);
}
