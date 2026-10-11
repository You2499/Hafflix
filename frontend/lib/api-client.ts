/**
 * Resilient API client for Cinema v3.
 * Automatically retries on transient connection resets (e.g. ECONNRESET on backend reloads or socket drops).
 * Every attempt carries a timeout so a hung connection (cold backend,
 * dev-server compile, stalled tunnel) can never wedge the UI forever.
 */

export const DEFAULT_API_TIMEOUT_MS = 10_000;

/**
 * Build an abort signal that fires after `timeoutMs` and also honours an
 * optional caller-provided signal. Returns undefined where timed signals
 * are unavailable so `fetch` still works.
 */
export function timeoutSignal(
  timeoutMs: number,
  userSignal?: AbortSignal | null,
): AbortSignal | undefined {
  if (userSignal?.aborted) return userSignal;
  if (typeof AbortSignal.timeout !== "function") return userSignal ?? undefined;
  const timed = AbortSignal.timeout(timeoutMs);
  if (!userSignal) return timed;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([userSignal, timed]);
  return timed;
}

/** fetch wrapper with a per-request timeout. Never throws for missing APIs. */
export function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = DEFAULT_API_TIMEOUT_MS,
): Promise<Response> {
  return fetch(url, { ...init, signal: timeoutSignal(timeoutMs, init.signal) });
}

function isUserAbort(err: unknown, userSignal?: AbortSignal | null): boolean {
  return (
    err instanceof DOMException &&
    err.name === "AbortError" &&
    Boolean(userSignal?.aborted)
  );
}

export async function apiFetch<T>(
  url: string,
  options: RequestInit = {},
  maxRetries: number = 2,
  backoffMs: number = 250,
  timeoutMs: number = DEFAULT_API_TIMEOUT_MS,
): Promise<T> {
  let attempt = 0;
  let lastError: unknown;

  while (attempt <= maxRetries) {
    try {
      const res = await fetch(url, {
        ...options,
        cache: options.cache ?? "no-store",
        signal: timeoutSignal(timeoutMs, options.signal),
      });

      if (res.ok) {
        return (await res.json()) as T;
      }

      if (res.status === 401) {
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("hafflix-auth-expired"));
        }
      }

      // Retry on 500/502/503/504 errors which can occur during backend reloads.
      // 4xx responses are client errors — retrying them is a self-inflicted
      // thundering herd, so they fail fast with the response body attached.
      if (res.status >= 500 && attempt < maxRetries) {
        attempt++;
        await new Promise((resolve) => setTimeout(resolve, backoffMs * attempt));
        continue;
      }

      const errorText = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}: ${errorText || res.statusText}`);
    } catch (err: unknown) {
      // Only network-level failures reach here — HTTP error responses are
      // thrown above and must NOT be retried. Timeouts (TimeoutError from
      // AbortSignal.timeout, AbortError from a dropped socket) are transient
      // and retryable — except an explicit caller abort, which is final.
      if (err instanceof Error && err.message.startsWith("HTTP ")) {
        throw err;
      }
      if (isUserAbort(err, options.signal)) {
        throw err;
      }
      lastError = err;
      if (attempt < maxRetries) {
        attempt++;
        await new Promise((resolve) => setTimeout(resolve, backoffMs * attempt));
        continue;
      }
      break;
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
