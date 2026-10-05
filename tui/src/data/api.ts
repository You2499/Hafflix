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

export function checkWorkerRunning(): boolean {
  try {
    const stdout = execSync('pgrep -f "app\\.worker\\.cli" 2>/dev/null || true').toString().trim();
    return stdout.length > 0;
  } catch {
    return false;
  }
}
