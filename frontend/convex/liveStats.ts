import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";

const MAX_TTL_MS = 10 * 60 * 1000;
const MAX_PAYLOAD_CHARS = 24_000;

async function requireAdmin(ctx: QueryCtx | MutationCtx, authToken: string) {
  const session = await ctx.db
    .query("sessions")
    .withIndex("by_token", (q) => q.eq("token", authToken))
    .first();
  if (!session || session.expiresAt <= Date.now()) throw new Error("Session expired. Please sign in again.");
  const caller = await ctx.db.get(session.userId as Id<"users">).catch(() => null);
  if (!caller || !caller.active || caller.role !== "admin") {
    throw new Error("Admin privileges required.");
  }
  return session;
}

function livePull(
  pulls: Array<{ active: boolean; expiresAt: number }>,
): { active: boolean } | null {
  const now = Date.now();
  const hit = pulls.find((p) => p.active && p.expiresAt > now);
  return hit ? { active: true } : null;
}

/**
 * Admin starts (or refreshes) a live-stats pull for a viewer. Short-lived by
 * design: the viewer's player streams snapshots only while this is live.
 */
export const requestPull = mutation({
  args: {
    authToken: v.string(),
    userId: v.string(),
    ttlSec: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const session = await requireAdmin(ctx, args.authToken);
    const ttlMs = Math.max(
      30_000,
      Math.min(MAX_TTL_MS, (args.ttlSec ?? 300) * 1000),
    );
    const now = Date.now();
    const existing = await ctx.db
      .query("stats_pulls")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();
    await Promise.all(
      existing
        .filter((p) => p.active)
        .map((p) => ctx.db.patch(p._id, { active: false })),
    );
    const id = await ctx.db.insert("stats_pulls", {
      userId: args.userId,
      adminId: String(session.userId),
      createdAt: now,
      expiresAt: now + ttlMs,
      active: true,
    });
    return { id, expiresAt: now + ttlMs };
  },
});

/**
 * Admin releases a pull early. The viewer's next publish is rejected and the
 * stream stops within seconds.
 */
export const cancelPull = mutation({
  args: {
    authToken: v.string(),
    userId: v.string(),
  },
  handler: async (ctx, args) => {
    await requireAdmin(ctx, args.authToken);
    const existing = await ctx.db
      .query("stats_pulls")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();
    await Promise.all(
      existing
        .filter((p) => p.active)
        .map((p) => ctx.db.patch(p._id, { active: false })),
    );
    return { cancelled: true };
  },
});

/**
 * Viewer poll (public, cheap): is any admin currently pulling my stats?
 * Polled only while the player is actually playing.
 */
export const activePull = query({
  args: {
    userId: v.string(),
  },
  handler: async (ctx, args) => {
    const pulls = await ctx.db
      .query("stats_pulls")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();
    const hit = livePull(pulls);
    if (!hit) return null;
    const full = pulls.find((p) => p.active && p.expiresAt > Date.now());
    return full ? { expiresAt: full.expiresAt } : null;
  },
});

/**
 * Viewer snapshot publish. Rejected unless a live pull session exists, so a
 * stale client can never stream telemetry uninvited.
 */
export const publish = mutation({
  args: {
    userId: v.string(),
    payload: v.string(),
  },
  handler: async (ctx, args) => {
    if (args.payload.length > MAX_PAYLOAD_CHARS) {
      throw new Error("Snapshot payload too large");
    }
    const pulls = await ctx.db
      .query("stats_pulls")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();
    if (!livePull(pulls)) return { published: false };
    const existing = await ctx.db
      .query("viewer_stats")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    if (existing) {
      await ctx.db.patch(existing._id, { payload: args.payload, updatedAt: Date.now() });
      return { published: true, id: existing._id };
    }
    const id = await ctx.db.insert("viewer_stats", {
      userId: args.userId,
      payload: args.payload,
      updatedAt: Date.now(),
    });
    return { published: true, id };
  },
});

/**
 * Admin live read: latest snapshot plus pull state for the freshness badge.
 */
export const latest = query({
  args: {
    authToken: v.string(),
    userId: v.string(),
  },
  handler: async (ctx, args) => {
    await requireAdmin(ctx, args.authToken);
    const [stats, pulls] = await Promise.all([
      ctx.db
        .query("viewer_stats")
        .withIndex("by_user", (q) => q.eq("userId", args.userId))
        .first(),
      ctx.db
        .query("stats_pulls")
        .withIndex("by_user", (q) => q.eq("userId", args.userId))
        .collect(),
    ]);
    const live = pulls
      .filter((p) => p.active)
      .sort((a, b) => b.expiresAt - a.expiresAt)[0];
    return {
      snapshot: stats ? { payload: stats.payload, updatedAt: stats.updatedAt } : null,
      pull:
        live && live.expiresAt > Date.now()
          ? { expiresAt: live.expiresAt, createdAt: live.createdAt }
          : null,
    };
  },
});
