import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { requireAdminSession } from "./users.js";

/**
 * Tuner feedback — explicit Like / Not for Me on TMDB discovery cards.
 * Scoped to Acquisition Radar + Tuner display only. Never touches
 * viewing_history / catalog taste / spotlight scoring.
 */

export const record = mutation({
  args: {
    userId: v.string(),
    tmdbId: v.number(),
    title: v.string(),
    posterUrl: v.optional(v.string()),
    signal: v.union(v.literal("like"), v.literal("not")),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("tuner_feedback")
      .withIndex("by_user_tmdb", (q) =>
        q.eq("userId", args.userId).eq("tmdbId", args.tmdbId)
      )
      .first();
    const payload = {
      userId: args.userId,
      tmdbId: args.tmdbId,
      title: args.title,
      posterUrl: args.posterUrl,
      signal: args.signal,
      updatedAt: Date.now(),
    };
    if (existing) {
      // Toggle off when the same signal is tapped again; flip otherwise.
      if (existing.signal === args.signal) {
        await ctx.db.delete(existing._id);
        return { signal: null };
      }
      await ctx.db.patch(existing._id, payload);
      return { signal: args.signal };
    }
    await ctx.db.insert("tuner_feedback", payload);
    return { signal: args.signal };
  },
});

export const listByUser = query({
  args: { userId: v.string() },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("tuner_feedback")
      .withIndex("by_user_updated", (q) => q.eq("userId", args.userId))
      .order("desc")
      .collect();
  },
});

/** All votes (admin radar aggregation; small N — tuner-only dataset). */
export const listAll = query({
  args: {},
  handler: async (ctx) => {
    return await ctx.db.query("tuner_feedback").collect();
  },
});

/** Self-service: delete ALL of one profile's own votes (same privilege as
 * record-toggle-off, which already deletes single rows without auth).
 * Used to clear a stale exploration dataset before a fresh feed. */
export const clearMine = mutation({
  args: { userId: v.string() },
  handler: async (ctx, args) => {
    if (!args.userId) throw new Error("A profile is required.");
    const rows = await ctx.db
      .query("tuner_feedback")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();
    for (const row of rows) await ctx.db.delete(row._id);
    return { deleted: rows.length };
  },
});

/** Admin: preview the full-reset blast radius (votes + distinct titles). */
export const purgePreview = query({
  args: { authToken: v.string() },
  handler: async (ctx, args) => {
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_token", (q) => q.eq("token", args.authToken))
      .first();
    if (!session || session.expiresAt <= Date.now())
      throw new Error("Session expired. Please sign in again.");
    const caller = await ctx.db.get(session.userId as unknown as Id<"users">).catch(() => null);
    if (!caller || !caller.active || caller.role !== "admin")
      throw new Error("Admin privileges required.");
    const rows = await ctx.db.query("tuner_feedback").collect();
    return { votes: rows.length, titles: new Set(rows.map((r) => r.tmdbId)).size };
  },
});

/** Admin: wipe ALL tuner votes (full dataset reset before a new exploration feed). */
export const purgeAll = mutation({
  args: { authToken: v.string() },
  handler: async (ctx, args) => {
    await requireAdminSession(ctx, args.authToken);
    const rows = await ctx.db.query("tuner_feedback").collect();
    for (const row of rows) await ctx.db.delete(row._id);
    return { deleted: rows.length };
  },
});

/** Global demand roll-up for Acquisition Radar (likes/dislikes per TMDB id). */
export const summary = query({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.query("tuner_feedback").collect();
    const byTmdb = new Map<
      number,
      { tmdbId: number; title: string; posterUrl?: string; likes: number; nots: number; updatedAt: number }
    >();
    for (const r of rows) {
      const entry =
        byTmdb.get(r.tmdbId) ??
        { tmdbId: r.tmdbId, title: r.title, posterUrl: r.posterUrl, likes: 0, nots: 0, updatedAt: 0 };
      if (r.signal === "like") entry.likes += 1;
      else entry.nots += 1;
      entry.updatedAt = Math.max(entry.updatedAt, r.updatedAt);
      if (!entry.posterUrl && r.posterUrl) entry.posterUrl = r.posterUrl;
      byTmdb.set(r.tmdbId, entry);
    }
    return [...byTmdb.values()].sort(
      (a, b) => b.likes - b.nots - (a.likes - a.nots) || b.updatedAt - a.updatedAt,
    );
  },
});
