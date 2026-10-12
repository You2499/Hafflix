import os from 'node:os';

/**
 * Primary LAN IPv4 for the Serve tab (same-WiFi access).
 *
 * Prefers the first non-internal, non-link-local IPv4 interface (typically
 * en0/Wi-Fi on macOS, e.g. 192.168.29.57). Falls back to 127.0.0.1 when no
 * LAN address exists, so the tab never renders an empty URL. Never throws.
 */
export function lanHost(): string {
  try {
    const ifaces = os.networkInterfaces();
    const candidates: string[] = [];
    for (const addrs of Object.values(ifaces)) {
      for (const a of addrs ?? []) {
        if (!a || a.family !== 'IPv4' || a.internal) continue;
        if (a.address.startsWith('169.254.')) continue;
        candidates.push(a.address);
      }
    }
    // Prefer common LAN ranges (home/office Wi-Fi) over anything exotic.
    const preferred =
      candidates.find((ip) => ip.startsWith('192.168.')) ??
      candidates.find((ip) => ip.startsWith('10.')) ??
      candidates.find((ip) => /^172\.(1[6-9]|2\d|3[01])\./.test(ip)) ??
      candidates[0];
    if (preferred) return preferred;
  } catch {
    // fall through to loopback
  }
  return '127.0.0.1';
}

/** http://<lan>:3000 — the Player URL phone/laptop on the same Wi-Fi open. */
export function playerUrl(port = 3000): string {
  return `http://${lanHost()}:${port}`;
}

/** http://<lan>:3000/admin — same-WiFi Admin URL. */
export function adminUrl(port = 3000): string {
  return `http://${lanHost()}:${port}/admin`;
}
