/**
 * Resilient API client for Cinema v3.
 * Automatically retries on transient connection resets (e.g. ECONNRESET on backend reloads or socket drops).
 */
export async function apiFetch<T>(
  url: string,
  options: RequestInit = {},
  maxRetries: number = 2,
  backoffMs: number = 250
): Promise<T> {
  let attempt = 0;
  let lastError: unknown;

  while (attempt <= maxRetries) {
    try {
      const res = await fetch(url, {
        ...options,
        cache: options.cache ?? "no-store",
      });

      if (res.ok) {
        return (await res.json()) as T;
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
      // thrown above and must NOT be retried.
      if (err instanceof Error && err.message.startsWith("HTTP ")) {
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
