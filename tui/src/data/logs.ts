import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import type { NetworkLogEntry, PublicAccessInfo } from './types.js';

const UVICORN_REGEX = /INFO:\s+(\S+)\s+-\s+"([A-Z]+)\s+([^\s"]+)\s+([^"]+)"\s+(\d+)\s*(.*)/;

export class LogWatcher {
  private offsets: Record<string, number> = {};

  tailNetworkLogs(logDir: string, maxLines = 80): NetworkLogEntry[] {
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

    // 2. Cloudflare log
    const cfPath = path.join(logDir, 'cloudflare.log');
    if (fs.existsSync(cfPath)) {
      try {
        const stat = fs.statSync(cfPath);
        const currSize = stat.size;
        let lastPos = this.offsets[cfPath] ?? Math.max(0, currSize - 15000);
        if (currSize < lastPos) lastPos = 0;

        if (currSize > lastPos) {
          const fd = fs.openSync(cfPath, 'r');
          const bufferSize = currSize - lastPos;
          const buf = Buffer.alloc(bufferSize);
          fs.readSync(fd, buf, 0, bufferSize, lastPos);
          fs.closeSync(fd);
          this.offsets[cfPath] = currSize;

          const text = buf.toString('utf8');
          const lines = text.split('\n');

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            const now = new Date();
            const timestamp = now.toTimeString().split(' ')[0];

            if (trimmed.includes('Registered tunnel connection') || trimmed.includes('Connection registered') || trimmed.includes('Your quick Tunnel')) {
              let cleanMsg = trimmed;
              if (cleanMsg.includes('INF')) cleanMsg = cleanMsg.split('INF').pop()?.trim() || cleanMsg;
              entries.push({
                timestamp,
                source: 'CLOUDFLARE',
                level: 'SUCCESS',
                message: cleanMsg,
                raw: `[CLOUDFLARE  ] 🟢 ${cleanMsg}`,
              });
            } else if (trimmed.includes('ERR') || trimmed.toLowerCase().includes('error')) {
              entries.push({
                timestamp,
                source: 'CLOUDFLARE',
                level: 'ERROR',
                message: trimmed,
                raw: `[CLOUDFLARE  ] 🔴 ${trimmed}`,
              });
            }
          }
        }
      } catch {
        // Safe fallback
      }
    }

    return entries;
  }
}

export function detectPublicAccess(logDir: string, publicPort = 3001): PublicAccessInfo {
  const info: PublicAccessInfo = {
    cloudflareUrl: null,
    cloudflareLocation: 'EDGE',
    cloudflareProtocol: 'HTTP/2',
    cloudflareStatus: 'OFFLINE',
    ipv6Url: null,
    ipv6Address: null,
    localDevUrl: 'http://127.0.0.1:3000',
    adminUrl: 'http://127.0.0.1:3000/admin',
    backendDocsUrl: 'http://127.0.0.1:8000/docs',
  };

  const cfLog = path.join(logDir, 'cloudflare.log');
  if (fs.existsSync(cfLog)) {
    try {
      const text = fs.readFileSync(cfLog, 'utf8');
      const urls = text.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/g);
      if (urls && urls.length > 0) {
        info.cloudflareUrl = urls[urls.length - 1];
        info.cloudflareStatus = 'CONNECTED';
      }

      const locs = text.match(/location=([a-zA-Z0-9]+)/g);
      if (locs && locs.length > 0) {
        info.cloudflareLocation = locs[locs.length - 1].replace('location=', '').toUpperCase();
      }

      const protos = text.match(/protocol=([a-zA-Z0-9]+)/g);
      if (protos && protos.length > 0) {
        info.cloudflareProtocol = protos[protos.length - 1].replace('protocol=', '').toUpperCase();
      }
    } catch {
      // fallback
    }
  }

  try {
    const stdout = execSync('ifconfig en0 2>/dev/null', { timeout: 500 }).toString();
    const match = stdout.match(/inet6\s+(2[0-9a-fA-F:]+)/);
    if (match) {
      info.ipv6Address = match[1];
      info.ipv6Url = `http://[${match[1]}]:${publicPort}`;
    }
  } catch {
    // fallback
  }

  return info;
}
