import { execFile, execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

export async function checkBackendHealth(backendUrl: string): Promise<{ ok: boolean; latencyMs: number | null }> {
  const url = `${backendUrl.replace(/\/+$/, '')}/healthz`;
  const start = performance.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1800) });
    await res.body?.cancel();
    const latencyMs = Math.round(performance.now() - start);
    return { ok: res.ok, latencyMs };
  } catch {
    return { ok: false, latencyMs: null };
  }
}

export async function retryJob(backendUrl: string, jobId: string): Promise<{ ok: boolean; message: string }> {
  const url = `${backendUrl.replace(/\/+$/, '')}/api/v3/processing/${encodeURIComponent(jobId)}/retry`;
  try {
    const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(5000) });
    const text = await res.text();
    return { ok: res.ok, message: text || (res.ok ? 'Job queued for retry' : 'Failed to retry job') };
  } catch (err: any) {
    return { ok: false, message: err?.message || 'Network error retrying job' };
  }
}

export function copyToClipboard(text: string): boolean {
  try {
    execFileSync('pbcopy', [], {input: text, timeout: 1500});
    return true;
  } catch {
    return false;
  }
}

let cachedWorker: { at: number; up: boolean } | null = null;
const WORKER_TTL_MS = 5000;

export function openInBrowser(url: string): boolean {
  if (!/^https?:\/\//.test(url)) return false;
  const child = spawn('open', [url], { stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
  return !!child.pid;
}

let restarting: Promise<boolean> | undefined;

export function restartTunnel(): Promise<boolean> {
  const { HAFFLIX_CONTROL: script, HAFFLIX_PYTHON: python } = process.env;
  if (!script || !python) return Promise.resolve(false);
  restarting ??= new Promise<boolean>(resolve => {
    execFile(python, [script, 'tunnel'], { timeout: 16000 }, error => resolve(!error));
  }).finally(() => { restarting = undefined; });
  return restarting;
}

export const restartFunnel = restartTunnel;


export function checkWorkerRunning(): boolean {
  // A process spawn every 1.5s tick jitters the render loop; worker
  // presence never flips faster than seconds.
  const now = Date.now();
  if (cachedWorker && now - cachedWorker.at < WORKER_TTL_MS) return cachedWorker.up;
  try {
    const status = JSON.parse(readFileSync(process.env.HAFFLIX_STATE || '', 'utf8'));
    cachedWorker = { at: now, up: Boolean(status.services?.worker?.ready && now / 1000 - status.updated < 30) };
    return cachedWorker.up;
  } catch {
    cachedWorker = { at: now, up: false };
    return false;
  }
}
