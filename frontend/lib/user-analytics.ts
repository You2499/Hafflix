export type AdminUserRow = {
  _id: string;
  username: string;
  role: "admin" | "viewer";
  createdAt: number;
  updatedAt: number;
  lastActiveAt?: number;
  activityCount?: number;
  active: boolean;
};

export type UserSortKey =
  | "newest"
  | "oldest"
  | "name"
  | "lastActive"
  | "mostActive"
  | "mostWatched";

export function relativeTime(ts: number | undefined | null, now = Date.now()): string {
  if (ts == null || !Number.isFinite(ts) || ts <= 0) return "Never";
  const diff = now - ts;
  if (diff < 0) {
    const futureMs = -diff;
    const min = Math.floor(futureMs / 60000);
    if (min < 1) return "in <1m";
    if (min < 60) return `in ${min}m`;
    const h = Math.floor(min / 60);
    if (h < 24) return `in ${h}h`;
    const d = Math.floor(h / 24);
    if (d < 7) return `in ${d}d`;
    if (d < 30) {
      const w = Math.floor(d / 7);
      return w <= 1 ? "in 1w" : `in ${w}w`;
    }
    if (d < 365) {
      const mo = Math.floor(d / 30);
      return mo <= 1 ? "in 1mo" : `in ${mo}mo`;
    }
    const y = Math.floor(d / 365);
    return y <= 1 ? "in 1y" : `in ${y}y`;
  }
  const min = Math.floor(diff / 60000);
  if (min < 1) return "Just now";
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  if (d < 30) {
    const w = Math.floor(d / 7);
    return w <= 1 ? "1w ago" : `${w}w ago`;
  }
  if (d < 365) {
    const mo = Math.floor(d / 30);
    return mo <= 1 ? "1mo ago" : `${mo}mo ago`;
  }
  const y = Math.floor(d / 365);
  return y <= 1 ? "1y ago" : `${y}y ago`;
}

export function formatSessionExpiry(expiresAt: number | undefined | null, now = Date.now()): string {
  if (expiresAt == null || !Number.isFinite(expiresAt) || expiresAt <= 0) return "expired";
  if (expiresAt <= now) {
    const elapsed = now - expiresAt;
    const min = Math.floor(elapsed / 60000);
    if (min < 1) return "expired just now";
    return `expired ${relativeTime(expiresAt, now)}`;
  }
  const remaining = expiresAt - now;
  const min = Math.floor(remaining / 60000);
  if (min < 1) return "expires in <1m";
  if (min < 60) return `expires in ${min}m`;
  const h = Math.floor(min / 60);
  if (h < 24) return `expires in ${h}h`;
  const d = Math.floor(h / 24);
  if (d < 30) return `expires in ${d}d`;
  const mo = Math.floor(d / 30);
  return `expires in ${mo}mo`;
}

export function formatDateYYYYMMDD(ts: number | undefined | null): string {
  if (ts == null || !Number.isFinite(ts) || ts <= 0) return "—";
  try {
    return new Date(ts).toISOString().slice(0, 10);
  } catch {
    return "—";
  }
}

export function isDormant(
  u: Pick<AdminUserRow, "active" | "lastActiveAt" | "createdAt">,
  now = Date.now(),
): boolean {
  if (!u.active) return false;
  return (u.lastActiveAt ?? u.createdAt) < now - 30 * 24 * 3600 * 1000;
}

export function filterUsers(
  users: AdminUserRow[],
  query: string,
  statusFilter: "ALL" | "ACTIVE" | "DISABLED",
  roleFilter: "ALL" | "admin" | "viewer",
): AdminUserRow[] {
  const q = query.trim().toLowerCase();
  return users.filter((u) => {
    if (statusFilter === "ACTIVE" && !u.active) return false;
    if (statusFilter === "DISABLED" && u.active) return false;
    if (roleFilter !== "ALL" && u.role !== roleFilter) return false;
    if (!q) return true;
    return (
      u.username.toLowerCase().includes(q) ||
      String(u._id).toLowerCase().includes(q)
    );
  });
}

export function sortUsers(
  users: AdminUserRow[],
  sort: UserSortKey,
  watchedCountByUser?: Record<string, number>,
): AdminUserRow[] {
  const next = [...users];
  switch (sort) {
    case "oldest":
      next.sort((a, b) => a.createdAt - b.createdAt);
      break;
    case "name":
      next.sort((a, b) => a.username.localeCompare(b.username));
      break;
    case "lastActive":
      next.sort(
        (a, b) =>
          (b.lastActiveAt ?? b.updatedAt ?? b.createdAt) -
          (a.lastActiveAt ?? a.updatedAt ?? a.createdAt),
      );
      break;
    case "mostActive":
      next.sort((a, b) => (b.activityCount ?? 0) - (a.activityCount ?? 0));
      break;
    case "mostWatched":
      next.sort(
        (a, b) =>
          (watchedCountByUser?.[String(b._id)] ?? 0) -
          (watchedCountByUser?.[String(a._id)] ?? 0),
      );
      break;
    case "newest":
    default:
      next.sort((a, b) => b.createdAt - a.createdAt);
      break;
  }
  return next;
}

export function getDateGroupLabel(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const DAY_MS = 24 * 60 * 60 * 1000;
  if (timestamp >= startOfToday) return "Today";
  if (timestamp >= startOfToday - DAY_MS) return "Yesterday";
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}
