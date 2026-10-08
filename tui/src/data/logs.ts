import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FunnelLogEntry, NetworkLogEntry, ServeInfo } from './types.js';

/** Same ~/... hardening as the DB layer: log dirs arrive from CLI/env. */
export function resolveLogDir(logDir: string): string {
  if (logDir === '~') return os.homedir();
  if (logDir.startsWith('~/')) return path.join(os.homedir(), logDir.slice(2));
  return logDir;
}

const UVICORN_REGEX = /INFO:\s+(\S+)\s+-\s+"([A-Z]+)\s+([^\s"]+)\s+([^"]+)"\s+(\d+)\s*(.*)/;

export class LogWatcher {
  private offsets: Record<string, number> = {};

  tailNetworkLogs(rawLogDir: string, maxLines = 80): NetworkLogEntry[] {
    const logDir = resolveLogDir(rawLogDir);
    const entries: NetworkLogEntry[] = [];
    if (!fs.existsSync(logDir)) return entries;

    // 1. Backend log (HTTP, API, HLS playback requests)
    const backendPath = path.join(logDir, 'backend.log');
    if (fs.existsSync(backendPath)) {
      try {
        const stat = fs.statSync(backendPath);
        const currSize = stat.size;
        let lastPos = this.offsets[backendPath] ?? Math.max(0, currSize - 35000);
        if (currSize < lastPos) lastPos = 0;

        if (currSize > lastPos) {
          const fd = fs.openSync(backendPath, 'r');
          const bufferSize = currSize - lastPos;
          const buf = Buffer.alloc(bufferSize);
          fs.readSync(fd, buf, 0, bufferSize, lastPos);
          fs.closeSync(fd);
          this.offsets[backendPath] = currSize;

          const text = buf.toString('utf8');
          const lines = text.split('\n');

          for (const line of lines.slice(-maxLines)) {
            const m = UVICORN_REGEX.exec(line);
            if (!m) continue;
            const [, ipRaw, method, reqPath, , statusStr, statusMsg] = m;
            if (reqPath.startsWith('/healthz')) continue; // Skip internal health checks

            const status = parseInt(statusStr, 10);
            const ip = (ipRaw || '').split(':')[0].replace(/[[\]]/g, '');

            let source: NetworkLogEntry['source'] = 'HTTP';
            if (reqPath.includes('/media/')) {
              if (reqPath.endsWith('.m3u8')) source = 'HLS MANIFEST';
              else if (reqPath.includes('/thumbnails/') || reqPath.match(/\.(webp|jpg|png)$/)) source = 'HLS THUMB';
              else if (reqPath.includes('/audio/')) source = 'HLS AUDIO';
              else if (reqPath.endsWith('.vtt')) source = 'SUBTITLE';
              else source = 'HLS VIDEO';
            } else if (reqPath.startsWith('/api/')) {
              source = 'API';
            }

            const now = new Date();
            const timestamp = now.toTimeString().split(' ')[0];

            entries.push({
              timestamp,
              source,
              level: status < 400 ? 'INFO' : 'ERROR',
              method,
              path: reqPath,
              ip,
              status,
              message: `${status} ${method} ${reqPath} (${ip})`,
              raw: `[${source.padEnd(12)}] ${status} ${method.padEnd(4)} ${reqPath} (${ip})`,
            });
          }
        }
      } catch {
        // Safe fallback
      }
    }

    // NOTE: funnel daemon lines live ONLY in Tab 4 (Serve), tailed from
    // funnel.log via tailFunnelLog below. They used to be interleaved here
    // too, which made Tab 3-right and Tab 4 the same content twice.

    return entries;
  }

  tailFunnelLog(rawLogDir: string, maxLines = 60): FunnelLogEntry[] {
    const logDir = resolveLogDir(rawLogDir);
    const out: FunnelLogEntry[] = [];
    const funnelPath = path.join(logDir, 'funnel.log');
    if (!fs.existsSync(funnelPath)) return out;
    try {
      const stat = fs.statSync(funnelPath);
      const currSize = stat.size;
      const key = `${funnelPath}:serve`;
      let lastPos = this.offsets[key] ?? Math.max(0, currSize - 20000);
      if (currSize < lastPos) lastPos = 0;
      if (currSize <= lastPos) return out;
      const fd = fs.openSync(funnelPath, 'r');
      const buf = Buffer.alloc(currSize - lastPos);
      fs.readSync(fd, buf, 0, currSize - lastPos, lastPos);
      fs.closeSync(fd);
      this.offsets[key] = currSize;
      const now = new Date();
      const fallbackStamp = now.toTimeString().split(' ')[0];
      for (const line of buf.toString('utf8').split('\n').slice(-maxLines)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        // Prefer the daemon's embedded event time (YYYY/MM/DD HH:MM:SS)
        // over tail time — otherwise a whole backlog prints "now".
        const embedded = trimmed.match(/^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}:\d{2}:\d{2})/);
        out.push({
          timestamp: embedded ? embedded[4] : fallbackStamp,
          message: trimmed.slice(0, 220),
          raw: trimmed.slice(0, 220),
        });
      }
    } catch {
      // Safe fallback
    }
    return out;
  }
}

let cachedServe: { at: number; info: ServeInfo } | null = null;
const SERVE_TTL_MS = 5000;

// URL truth probe, cached 30s: serve-config queries have lied ("No serve
// config" while the URL demonstrably serves), so the URL itself is the
// arbiter. Slow (relay round-trip) — never on the hot path uncached.
let cachedProbe: { at: number; ok: boolean; url: string } | null = null;
const PROBE_TTL_MS = 30000;

function probeFunnelUrl(url: string): boolean {
  const now = Date.now();
  if (cachedProbe && cachedProbe.url === url && now - cachedProbe.at < PROBE_TTL_MS) {
    return cachedProbe.ok;
  }
  let ok = false;
  try {
    const code = execFileSync(
      'curl',
      ['-s', '-o', '/dev/null', '-w', '%{http_code}', '--connect-timeout', '3', '--max-time', '6', `${url}/`],
      { timeout: 8000, encoding: 'utf8' },
    );
    ok = typeof code === 'string' && code.trim() === '200';
  } catch {
    ok = false;
  }
  cachedProbe = { at: now, ok, url };
  return ok;
}

function runTailscale(args: string[]): string | null {
  try {
    const out = execFileSync('tailscale', args, { timeout: 4000, encoding: 'utf8' });
    return typeof out === 'string' ? out : null;
  } catch {
    return null;
  }
}

export function detectServeAccess(): ServeInfo {
  const now = Date.now();
  if (cachedServe && now - cachedServe.at < SERVE_TTL_MS) return cachedServe.info;
  const info = detectServeAccessUncached();
  cachedServe = { at: now, info };
  return info;
}

function detectServeAccessUncached(): ServeInfo {
  const info: ServeInfo = {
    funnelUrl: null,
    funnelStatus: 'UNKNOWN',
    tailnet: null,
    nodeName: null,
    nodeOnline: false,
    localDevUrl: 'http://127.0.0.1:3000',
    adminUrl: 'http://127.0.0.1:3000/admin',
    backendDocsUrl: 'http://127.0.0.1:8000/docs',
  };

  const statusJson = runTailscale(['status', '--json']);
  if (statusJson) {
    try {
      const parsed = JSON.parse(statusJson);
      if (parsed?.MagicDNSSuffix) info.tailnet = String(parsed.MagicDNSSuffix);
      const self = parsed?.Self ?? {};
      if (self.DNSName) info.nodeName = String(self.DNSName).split('.')[0];
      info.nodeOnline = self.Online === true;
    } catch {
      // fallback below
    }
  }
  if (!info.nodeOnline) {
    const plain = runTailscale(['status']);
    info.nodeOnline = plain !== null && !plain.includes('Logged out');
  }

  const funnel = runTailscale(['funnel', 'status']);
  // NOTE: `funnel status` serve-config output has proven unreliable (shows
  // "No serve config" while the URL demonstrably serves). Truth lives in
  // start.sh's supervisor, which HTTPS-probes the URL; here a live funnel
  // process + our MagicDNS name is enough for display (errors surface in
  // the Serve tab's funnel.log tail).
  let procAlive = false;
  try {
    const pids = execFileSync('pgrep', ['-f', 'tailscale funnel'], { timeout: 2000, encoding: 'utf8' });
    procAlive = typeof pids === 'string' && pids.trim().length > 0;
  } catch {
    procAlive = false;
  }
  if (funnel) {
    const url = funnel.match(/https:\/\/[A-Za-z0-9.-]+\.ts\.net/);
    if (url) {
      info.funnelUrl = url[0];
      info.funnelStatus = 'SERVING';
    }
  }
  // Serve config can outlive any CLI process (it lives in the tailscaled
  // daemon), so the MagicDNS fallback must not require a live process —
  // the URL probe below is the verdict either way.
  if (!info.funnelUrl) {
    try {
      const statusJson = runTailscale(['status', '--json']);
      const dns = statusJson ? JSON.parse(statusJson)?.Self?.DNSName : null;
      if (typeof dns === 'string' && dns.length > 1) {
        info.funnelUrl = `https://${dns.replace(/\.$/, '')}`;
      }
    } catch {
      // display falls through below
    }
  }
  if (info.funnelUrl) {
    // Process presence is only a hint (serve config can outlive any CLI
    // process); the URL probe is the verdict.
    info.funnelStatus = probeFunnelUrl(info.funnelUrl) ? 'SERVING' : procAlive ? 'UNKNOWN' : 'DOWN';
  } else {
    info.funnelStatus = procAlive ? 'UNKNOWN' : 'DOWN';
  }

  return info;
}
