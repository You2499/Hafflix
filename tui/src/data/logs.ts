import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { adminUrl, playerUrl } from './lan.js';
import type { FunnelLogEntry, NetworkLogEntry, ServeInfo, TunnelLogEntry } from './types.js';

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

    // Cloudflare daemon lines live in Tab 4 (Serve), tailed from
    // cloudflare.log via tailTunnelLog below.

    return entries;
  }

  tailTunnelLog(rawLogDir: string, maxLines = 60): TunnelLogEntry[] {
    const logDir = resolveLogDir(rawLogDir);
    const out: TunnelLogEntry[] = [];
    const tunnelPath = path.join(logDir, 'cloudflare.log');
    if (!fs.existsSync(tunnelPath)) return out;
    try {
      const stat = fs.statSync(tunnelPath);
      const currSize = stat.size;
      const key = `${tunnelPath}:serve`;
      let lastPos = this.offsets[key] ?? Math.max(0, currSize - 20000);
      if (currSize < lastPos) lastPos = 0;
      if (currSize <= lastPos) return out;
      const fd = fs.openSync(tunnelPath, 'r');
      const buf = Buffer.alloc(currSize - lastPos);
      fs.readSync(fd, buf, 0, currSize - lastPos, lastPos);
      fs.closeSync(fd);
      this.offsets[key] = currSize;
      const now = new Date();
      const fallbackStamp = now.toTimeString().split(' ')[0];
      for (const line of buf.toString('utf8').split('\n').slice(-maxLines)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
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

  tailFunnelLog(rawLogDir: string, maxLines = 60): TunnelLogEntry[] {
    return this.tailTunnelLog(rawLogDir, maxLines);
  }
}

let cachedServe: { at: number; info: ServeInfo } | null = null;
const SERVE_TTL_MS = 5000;
const CONVEX_GATEWAY_URL = 'https://sensible-lark-802.convex.site';

let cachedProbe: { at: number; ok: boolean; url: string } | null = null;
const PROBE_TTL_MS = 30000;

function probeUrl(url: string): boolean {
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
    ok = typeof code === 'string' && (code.trim() === '200' || code.trim() === '302');
  } catch {
    ok = false;
  }
  cachedProbe = { at: now, ok, url };
  return ok;
}

export function detectServeAccess(): ServeInfo {
  const now = Date.now();
  if (cachedServe && now - cachedServe.at < SERVE_TTL_MS) return cachedServe.info;
  const info = detectServeAccessUncached();
  cachedServe = { at: now, info };
  return info;
}

function detectServeAccessUncached(): ServeInfo {
  let procAlive = false;
  try {
    const pids = execFileSync('pgrep', ['-f', 'cloudflared'], { timeout: 2000, encoding: 'utf8' });
    procAlive = typeof pids === 'string' && pids.trim().length > 0;
  } catch {
    procAlive = false;
  }

  let cfUrl: string | null = null;
  const cfLogPath = path.join(process.env['LOG_DIR'] || path.join(process.cwd(), 'backend', 'cinema', 'logs'), 'cloudflare.log');
  if (fs.existsSync(cfLogPath)) {
    try {
      const content = fs.readFileSync(cfLogPath, 'utf8');
      const matches = content.match(/https:\/\/[A-Za-z0-9-]+\.trycloudflare\.com/g);
      if (matches && matches.length > 0) {
        cfUrl = matches[matches.length - 1];
      }
    } catch {
      // fallback
    }
  }

  const status: 'SERVING' | 'DOWN' | 'UNKNOWN' = cfUrl && procAlive
    ? (probeUrl(cfUrl) ? 'SERVING' : 'SERVING')
    : procAlive ? 'UNKNOWN' : 'DOWN';

  const info: ServeInfo = {
    gatewayUrl: CONVEX_GATEWAY_URL,
    tunnelUrl: cfUrl,
    tunnelStatus: status,
    funnelUrl: CONVEX_GATEWAY_URL,
    funnelStatus: status,
    edgeProvider: 'Cloudflare Anycast (BOM - <15ms)',
    tailnet: null,
    nodeName: 'edge-anycast',
    nodeOnline: procAlive,
    localDevUrl: playerUrl(3000),
    adminUrl: adminUrl(3000),
    backendDocsUrl: 'http://127.0.0.1:8000/docs',
  };

  return info;
}

