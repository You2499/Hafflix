import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { requireAdminSession, pruneSessionsForUser, MAX_SESSIONS_PER_USER } from "./users.js";

type SanitizedUser = {
  _id: Id<"users">;
  username: string;
  role: "admin" | "viewer";
  createdAt: number;
  updatedAt: number;
  lastActiveAt?: number;
  activityCount?: number;
  active: boolean;
};

function sanitize(u: {
  _id: Id<"users">;
  username: string;
  role: "admin" | "viewer";
  createdAt: number;
  updatedAt: number;
  lastActiveAt?: number;
  activityCount?: number;
  active: boolean;
}): SanitizedUser {
  return {
    _id: u._id,
    username: u.username,
    role: u.role,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
    lastActiveAt: u.lastActiveAt,
    activityCount: u.activityCount,
    active: u.active,
  };
}

async function movieByAssetId(ctx: QueryCtx, assetId: string) {
  return await ctx.db
    .query("movies")
    .withIndex("by_assetId", (q) => q.eq("assetId", assetId))
    .first();
}

/**
 * Admin-gated user directory + global counts.
 * Replaces the open `users.list` for the Admin console so viewer tokens
 * (and anonymous callers) cannot enumerate accounts.
 */
export const adminList = query({
  args: { authToken: v.string() },
  handler: async (ctx, args) => {
    // Read-only admin gate: resolve live role from the bearer token.
    // query ctx variant — mirror requireAdminSession logic without mutation ctx.
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_token", (q) => q.eq("token", args.authToken))
      .first();
    if (!session || session.expiresAt <= Date.now()) throw new Error("Session expired. Please sign in again.");
    const caller = await ctx.db.get(session.userId as Id<"users">).catch(() => null);
    if (!caller || !caller.active || caller.role !== "admin")
      throw new Error("Admin privileges required.");
    const users = await ctx.db.query("users").collect();
    return users
      .map(sanitize)
      .sort((a, b) => b.createdAt - a.createdAt);
  },
});

/**
 * Global overview aggregates for the Users hero card.
 * All counts computed server-side from live tables — no client fan-out.
 */
export const overview = query({
  args: { authToken: v.string() },
  handler: async (ctx, args) => {
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_token", (q) => q.eq("token", args.authToken))
      .first();
    if (!session || session.expiresAt <= Date.now()) throw new Error("Session expired. Please sign in again.");
    const caller = await ctx.db.get(session.userId as Id<"users">).catch(() => null);
    if (!caller || !caller.active || caller.role !== "admin")
      throw new Error("Admin privileges required.");

    const now = Date.now();
    const DAY = 24 * 3600 * 1000;
    const users = await ctx.db.query("users").collect();
    const total = users.length;
    const active = users.filter((u) => u.active).length;
    const disabled = total - active;
    const admins = users.filter((u) => u.role === "admin").length;
    const viewers = total - admins;
    const active24h = users.filter((u) => (u.lastActiveAt ?? 0) > now - DAY).length;
    const active7d = users.filter((u) => (u.lastActiveAt ?? 0) > now - 7 * DAY).length;
    const dormant30d = users.filter(
      (u) => u.active && (u.lastActiveAt ?? u.createdAt) < now - 30 * DAY,
    ).length;
    const new7d = users.filter((u) => u.createdAt > now - 7 * DAY).length;

    const [watchlistRows, continueRows, historyRows, sessions] = await Promise.all([
      ctx.db.query("watchlist").collect(),
      ctx.db.query("continue_watching").collect(),
      ctx.db.query("viewing_history").collect(),
      ctx.db.query("sessions").collect(),
    ]);
    const validIds = new Set(users.map((u) => String(u._id)));
    let orphans = 0;
    for (const r of [...watchlistRows, ...continueRows, ...historyRows]) {
      if (!validIds.has(r.userId)) orphans += 1;
    }

    // Top titles by completions (server-side, top 5).
    const byAsset = new Map<string, { assetId: string; title: string; completions: number; queued: number }>();
    for (const h of historyRows) {
      const e = byAsset.get(h.assetId) ?? {
        assetId: h.assetId,
        title: h.movie?.title ?? h.assetId,
        completions: 0,
        queued: 0,
      };
      e.completions += 1;
      if (!e.title || e.title === e.assetId) e.title = h.movie?.title ?? e.assetId;
      byAsset.set(h.assetId, e);
    }
    for (const w of watchlistRows) {
      const e = byAsset.get(w.assetId) ?? {
        assetId: w.assetId,
        title: w.movie?.title ?? w.assetId,
        completions: 0,
        queued: 0,
      };
      e.queued += 1;
      byAsset.set(w.assetId, e);
    }
    const topTitles = [...byAsset.values()]
      .sort((a, b) => b.completions - a.completions || b.queued - a.queued)
      .slice(0, 5);

    return {
      counts: { total, active, disabled, admins, viewers, active24h, active7d, dormant30d, new7d },
      watchTotals: {
        completed: historyRows.length,
        queued: watchlistRows.length,
        resuming: continueRows.filter((r) => !r.completed).length,
        sessionsActive: sessions.filter((s) => s.expiresAt > now).length,
      },
      orphans,
      topTitles,
    };
  },
});

/**
 * Per-user watch counts for the directory table — one round-trip instead
 * of N detail queries. Maps userId string -> {watchlist,resuming,completed}.
 */
export const countsByUser = query({
  args: { authToken: v.string() },
  handler: async (ctx, args) => {
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_token", (q) => q.eq("token", args.authToken))
      .first();
    if (!session || session.expiresAt <= Date.now()) throw new Error("Session expired. Please sign in again.");
    const caller = await ctx.db.get(session.userId as Id<"users">).catch(() => null);
    if (!caller || !caller.active || caller.role !== "admin")
      throw new Error("Admin privileges required.");
    const [w, c, h] = await Promise.all([
      ctx.db.query("watchlist").collect(),
      ctx.db.query("continue_watching").collect(),
      ctx.db.query("viewing_history").collect(),
    ]);
    const out: Record<string, { watchlist: number; resuming: number; completed: number }> = {};
    for (const row of w) {
      const e = (out[row.userId] ??= { watchlist: 0, resuming: 0, completed: 0 });
      e.watchlist += 1;
    }
    for (const row of c) {
      if (row.completed) continue;
      const e = (out[row.userId] ??= { watchlist: 0, resuming: 0, completed: 0 });
      e.resuming += 1;
    }
    for (const row of h) {
      const e = (out[row.userId] ??= { watchlist: 0, resuming: 0, completed: 0 });
      e.completed += 1;
    }
    return out;
  },
});

/**
 * Full 360° detail for one user — profile, counts, watch state, sessions.
 * Movie rows enriched with the live `movies` title when snapshots are thin
 * (history rows carry no genres/backdrop).
 */
export const detail = query({
  args: { authToken: v.string(), userId: v.string() },
  handler: async (ctx, args) => {
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_token", (q) => q.eq("token", args.authToken))
      .first();
    if (!session || session.expiresAt <= Date.now()) throw new Error("Session expired. Please sign in again.");
    const caller = await ctx.db.get(session.userId as Id<"users">).catch(() => null);
    if (!caller || !caller.active || caller.role !== "admin")
      throw new Error("Admin privileges required.");

    const profileRow = await ctx.db.get(args.userId as Id<"users">).catch(() => null);
    const profile = profileRow ? sanitize(profileRow) : null;
    if (!profile) throw new Error("User not found");

    const [watchlist, continueRows, historyRows, sessions, picks, state] = await Promise.all([
      ctx.db
        .query("watchlist")
        .withIndex("by_user_added", (q) => q.eq("userId", args.userId))
        .order("desc")
        .collect(),
      ctx.db
        .query("continue_watching")
        .withIndex("by_user", (q) => q.eq("userId", args.userId))
        .collect(),
      ctx.db
        .query("viewing_history")
        .withIndex("by_user_watched", (q) => q.eq("userId", args.userId))
        .order("desc")
        .collect(),
      ctx.db.query("sessions").collect(),
      ctx.db
        .query("spotlight_picks")
        .withIndex("by_user_picked", (q) => q.eq("userId", args.userId))
        .order("desc")
        .take(14),
      ctx.db
        .query("spotlight_state")
        .withIndex("by_user", (q) => q.eq("userId", args.userId))
        .collect(),
    ]);

    const userSessions = sessions
      .filter((s) => s.userId === args.userId)
      .map((s) => ({
        _id: s._id,
        tokenPrefix: s.token.slice(0, 8),
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        expired: s.expiresAt <= Date.now(),
        isCurrent: s.token === args.authToken,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);

    // Enrich unique assets with live movie metadata (title/poster/genres).
    const assetIds = [...new Set([...watchlist.map((w) => w.assetId), ...continueRows.map((c) => c.assetId), ...historyRows.map((h) => h.assetId)])];
    const movieMap: Record<string, { title?: string; posterUrl?: string | null; genres?: string[]; releaseYear?: number | null; runtimeMin?: number | null }> = {};
    for (const assetId of assetIds.slice(0, 120)) {
      const m = await movieByAssetId(ctx, assetId);
      if (m) {
        movieMap[assetId] = {
          title: m.title,
          posterUrl: m.posterUrl ?? null,
          genres: m.genres,
          releaseYear: m.releaseYear ?? null,
          runtimeMin: m.runtimeMin ?? null,
        };
      }
    }

    continueRows.sort((a, b) => b.updatedAt - a.updatedAt);

    return {
      profile,
      isSelf: String(caller._id) === args.userId,
      counts: {
        watchlist: watchlist.length,
        resuming: continueRows.filter((r) => !r.completed).length,
        completed: historyRows.length,
        sessions: userSessions.length,
      },
      watchlist,
      continueWatching: continueRows,
      history: historyRows,
      sessions: userSessions,
      spotlight: { picks, state },
      movies: movieMap,
    };
  },
});

/**
 * Counts backing the delete confirmation preview.
 */
export const deletePreview = query({
  args: { authToken: v.string(), userId: v.string() },
  handler: async (ctx, args) => {
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_token", (q) => q.eq("token", args.authToken))
      .first();
    if (!session || session.expiresAt <= Date.now()) throw new Error("Session expired. Please sign in again.");
    const caller = await ctx.db.get(session.userId as Id<"users">).catch(() => null);
    if (!caller || !caller.active || caller.role !== "admin")
      throw new Error("Admin privileges required.");
    const [w, c, h, ss, sp] = await Promise.all([
      ctx.db.query("watchlist").withIndex("by_user", (q) => q.eq("userId", args.userId)).collect(),
      ctx.db.query("continue_watching").withIndex("by_user", (q) => q.eq("userId", args.userId)).collect(),
      ctx.db.query("viewing_history").withIndex("by_user", (q) => q.eq("userId", args.userId)).collect(),
      ctx.db.query("spotlight_state").withIndex("by_user", (q) => q.eq("userId", args.userId)).collect(),
      ctx.db.query("spotlight_picks").withIndex("by_user_picked", (q) => q.eq("userId", args.userId)).collect(),
    ]);
    const sessions = (await ctx.db.query("sessions").collect()).filter((s) => s.userId === args.userId);
    return {
      watchlist: w.length,
      continueWatching: c.length,
      history: h.length,
      spotlight: ss.length + sp.length,
      sessions: sessions.length,
    };
  },
});

/**
 * Admin edit: rename / change role / enable-disable in one audited path.
 * Self-demotion and self-disable are blocked — the console must never
 * lock its own operator out.
 */
export const updateUser = mutation({
  args: {
    authToken: v.string(),
    userId: v.id("users"),
    username: v.optional(v.string()),
    role: v.optional(v.union(v.literal("admin"), v.literal("viewer"))),
    active: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const caller = await requireAdminSession(ctx, args.authToken);
    const target = await ctx.db.get(args.userId);
    if (!target) throw new Error("User not found");
    const isSelf = String(caller._id) === String(target._id);

    const patch: Record<string, unknown> = { updatedAt: Date.now() };

    if (args.username !== undefined) {
      const clean = args.username.trim().toLowerCase();
      if (clean.length < 3) throw new Error("Username must be at least 3 characters long");
      if (clean.length > 20) throw new Error("Username cannot exceed 20 characters");
      if (!/^[a-zA-Z0-9_]+$/.test(clean))
        throw new Error("Username may only contain letters, numbers, and underscores");
      if (clean !== target.username) {
        const existing = await ctx.db
          .query("users")
          .withIndex("by_username", (q) => q.eq("username", clean))
          .first();
        if (existing && String(existing._id) !== String(target._id))
          throw new Error(`Username "${clean}" is already taken`);
        patch.username = clean;
      }
    }
    if (args.role !== undefined && args.role !== target.role) {
      if (isSelf && target.role === "admin" && args.role !== "admin")
        throw new Error("You cannot demote your own admin account.");
      patch.role = args.role;
    }
    if (args.active !== undefined && args.active !== target.active) {
      if (isSelf && !args.active) throw new Error("You cannot disable your own account.");
      patch.active = args.active;
    }
    if (Object.keys(patch).length <= 1) return { updated: false };
    await ctx.db.patch(target._id, patch);
    return { updated: true };
  },
});

async function requireAdminForUserId(ctx: MutationCtx, authToken: string) {
  return await requireAdminSession(ctx, authToken);
}

async function findByUserAsset(
  ctx: MutationCtx,
  table: "watchlist" | "continue_watching" | "viewing_history",
  userId: string,
  assetId: string,
) {
  return await ctx.db
    .query(table)
    .withIndex("by_user_asset", (q) => q.eq("userId", userId).eq("assetId", assetId))
    .first();
}

/** Remove one queued title (support: "stuck in watchlist"). */
export const removeWatchlistItem = mutation({
  args: { authToken: v.string(), userId: v.string(), assetId: v.string() },
  handler: async (ctx, args) => {
    await requireAdminForUserId(ctx, args.authToken);
    const row = await findByUserAsset(ctx, "watchlist", args.userId, args.assetId);
    if (row) await ctx.db.delete(row._id);
    return { removed: Boolean(row) };
  },
});

/** Remove one completed screening (support: "wrong title in history"). */
export const removeHistoryItem = mutation({
  args: { authToken: v.string(), userId: v.string(), assetId: v.string() },
  handler: async (ctx, args) => {
    await requireAdminForUserId(ctx, args.authToken);
    const row = await findByUserAsset(ctx, "viewing_history", args.userId, args.assetId);
    if (row) await ctx.db.delete(row._id);
    return { removed: Boolean(row) };
  },
});

/** Clear a user's entire screening ledger. */
export const clearHistory = mutation({
  args: { authToken: v.string(), userId: v.string() },
  handler: async (ctx, args) => {
    await requireAdminForUserId(ctx, args.authToken);
    const rows = await ctx.db
      .query("viewing_history")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();
    await Promise.all(rows.map((r) => ctx.db.delete(r._id)));
    return { cleared: rows.length };
  },
});

/** Reset resume point to 0 (support: "resume stuck at credits"). */
export const resetProgress = mutation({
  args: { authToken: v.string(), userId: v.string(), assetId: v.string() },
  handler: async (ctx, args) => {
    await requireAdminForUserId(ctx, args.authToken);
    const row = await findByUserAsset(ctx, "continue_watching", args.userId, args.assetId);
    if (!row) return { reset: false };
    await ctx.db.patch(row._id, { position_seconds: 0, completed: false, updatedAt: Date.now() });
    return { reset: true };
  },
});

/** Dismiss a resume row (marks completed — hides from Continue Watching). */
export const dismissContinue = mutation({
  args: { authToken: v.string(), userId: v.string(), assetId: v.string() },
  handler: async (ctx, args) => {
    await requireAdminForUserId(ctx, args.authToken);
    const row = await findByUserAsset(ctx, "continue_watching", args.userId, args.assetId);
    if (!row) return { dismissed: false };
    await ctx.db.patch(row._id, { completed: true, updatedAt: Date.now() });
    return { dismissed: true };
  },
});

/** Restore a dismissed resume row. */
export const restoreContinue = mutation({
  args: { authToken: v.string(), userId: v.string(), assetId: v.string() },
  handler: async (ctx, args) => {
    await requireAdminForUserId(ctx, args.authToken);
    const row = await findByUserAsset(ctx, "continue_watching", args.userId, args.assetId);
    if (!row) return { restored: false };
    await ctx.db.patch(row._id, { completed: false, updatedAt: Date.now() });
    return { restored: true };
  },
});

/** Clear frozen hero + rotation picks (support: "hero stuck"). */
export const clearSpotlight = mutation({
  args: { authToken: v.string(), userId: v.string() },
  handler: async (ctx, args) => {
    await requireAdminForUserId(ctx, args.authToken);
    const [a, b] = await Promise.all([
      ctx.db.query("spotlight_state").withIndex("by_user", (q) => q.eq("userId", args.userId)).collect(),
      ctx.db.query("spotlight_picks").withIndex("by_user_picked", (q) => q.eq("userId", args.userId)).collect(),
    ]);
    await Promise.all([...a, ...b].map((r) => ctx.db.delete(r._id)));
    return { cleared: a.length + b.length };
  },
});

/** Sweep expired sessions + enforce the per-user cap (support hub button). */
export const cleanupSessions = mutation({
  args: { authToken: v.string(), userId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireAdminForUserId(ctx, args.authToken);
    if (args.userId) {
      const r = await pruneSessionsForUser(ctx, args.userId, MAX_SESSIONS_PER_USER);
      return { users: 1, ...r };
    }
    const sessions = await ctx.db.query("sessions").collect();
    const userIds = [...new Set(sessions.map((s) => s.userId))];
    let expired = 0;
    let capped = 0;
    for (const id of userIds) {
      const r = await pruneSessionsForUser(ctx, id, MAX_SESSIONS_PER_USER);
      expired += r.expired;
      capped += r.capped;
    }
    return { users: userIds.length, expired, capped };
  },
});

/** Revoke one bearer session (support: "stuck login / lost device"). */
export const revokeSession = mutation({
  args: { authToken: v.string(), sessionId: v.id("sessions") },
  handler: async (ctx, args) => {
    const caller = await requireAdminForUserId(ctx, args.authToken);
    const row = await ctx.db.get(args.sessionId);
    if (!row) return { revoked: false };
    // Never revoke the caller's own current session by accident — require
    // explicit logout for that path so support can't lock itself out.
    if (row.token === args.authToken)
      throw new Error("Use Sign out for your own session — it cannot be revoked here.");
    void caller;
    await ctx.db.delete(row._id);
    return { revoked: true };
  },
});

/** Revoke all sessions for a user EXCEPT the caller's current session. */
export const revokeOtherSessions = mutation({
  args: { authToken: v.string(), userId: v.string() },
  handler: async (ctx, args) => {
    await requireAdminForUserId(ctx, args.authToken);
    const sessions = await ctx.db.query("sessions").collect();
    const userSessions = sessions.filter((s) => s.userId === args.userId);
    let revoked = 0;
    for (const s of userSessions) {
      if (s.token === args.authToken) continue;
      await ctx.db.delete(s._id);
      revoked += 1;
    }
    return { revoked };
  },
});

