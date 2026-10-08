import { execSync, spawn } from 'node:child_process';

export async function checkBackendHealth(backendUrl: string): Promise<{ ok: boolean; latencyMs: number | null }> {
  const url = `${backendUrl.replace(/\/+$/, '')}/healthz`;
  const start = performance.now();
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1800);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);
    const latencyMs = Math.round(performance.now() - start);
    return { ok: res.ok, latencyMs };
  } catch {
    return { ok: false, latencyMs: null };
  }
}

export async function retryJob(backendUrl: string, jobId: string): Promise<{ ok: boolean; message: string }> {
  const url = `${backendUrl.replace(/\/+$/, '')}/api/v3/processing/${encodeURIComponent(jobId)}/retry`;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(url, { method: 'POST', signal: controller.signal });
    clearTimeout(timeout);
    const text = await res.text();
    return { ok: res.ok, message: text || (res.ok ? 'Job queued for retry' : 'Failed to retry job') };
  } catch (err: any) {
    return { ok: false, message: err?.message || 'Network error retrying job' };
  }
}

export function copyToClipboard(text: string): boolean {
  try {
    const proc = spawn('pbcopy', [], { stdio: ['pipe', 'ignore', 'ignore'] });
    proc.stdin.write(text);
    proc.stdin.end();
    return true;
  } catch {
    try {
      execSync(`printf "%s" "${text.replace(/"/g, '\\"')}" | pbcopy 2>/dev/null`);
      return true;
    } catch {
      return false;
    }
  }
}

export function openInBrowser(url: string): boolean {
  try {
    spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    return true;
  } catch {
    return false;
  }
}

let cachedWorker: { at: number; up: boolean } | null = null;
const WORKER_TTL_MS = 5000;

export function restartFunnel(): boolean {
  // SIGTERM the funnel daemon; start.sh's supervisor re-attaches within
  // seconds (or the next boot does). Never touches tailscaled itself.
  try {
    execSync('pkill -f "tailscale funnel" 2>/dev/null || true');
    return true;
  } catch {
    return false;
  }
}

export function checkWorkerRunning(): boolean {
  // A process spawn every 1.5s tick jitters the render loop; worker
  // presence never flips faster than seconds.
  const now = Date.now();
  if (cachedWorker && now - cachedWorker.at < WORKER_TTL_MS) return cachedWorker.up;
  try {
    const stdout = execSync('pgrep -f "app\\.worker\\.cli" 2>/dev/null || true').toString().trim();
    cachedWorker = { at: now, up: stdout.length > 0 };
    return cachedWorker.up;
  } catch {
    cachedWorker = { at: now, up: false };
    return false;
  }
}
