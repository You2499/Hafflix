import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { requireAdminSession } from "./users.js";

/**
 * Per-viewer Spotlight history — which titles headlined each profile's
 * billboard and when. Rotation is personal: one viewer's hero never
 * affects another's. Rows without a userId predate per-viewer history
 * and are ignored by scoped queries (rotation restarts cleanly).
 */
export const recentPicks = query({
  args: {
    limit: v.optional(v.number()),
    userId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const limit = Math.min(Math.max(args.limit ?? 14, 1), 50);
    if (args.userId) {
      return await ctx.db
        .query("spotlight_picks")
        .withIndex("by_user_picked", (q) => q.eq("userId", args.userId as string))
        .order("desc")
        .take(limit);
    }
    return await ctx.db
      .query("spotlight_picks")
      .withIndex("by_pickedAt")
      .order("desc")
      .take(limit);
  },
});

export const recordPick = mutation({
  args: {
    assetId: v.string(),
    userId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const dateKey = new Date(now).toISOString().slice(0, 10);
    const existing = args.userId
      ? await ctx.db
          .query("spotlight_picks")
          .withIndex("by_user_date_asset", (q) =>
            q
              .eq("userId", args.userId as string)
              .eq("dateKey", dateKey)
              .eq("assetId", args.assetId),
          )
          .first()
      : await ctx.db
          .query("spotlight_picks")
          .withIndex("by_date_asset", (q) =>
            q.eq("dateKey", dateKey).eq("assetId", args.assetId),
          )
          .first();
    if (existing) return { id: existing._id, deduped: true };
    const id = await ctx.db.insert("spotlight_picks", {
      assetId: args.assetId,
      pickedAt: now,
      dateKey,
      ...(args.userId ? { userId: args.userId } : {}),
    });
    // Bound the table — rotation only looks back ~14 picks.
    const overflow = await ctx.db
      .query("spotlight_picks")
      .withIndex("by_pickedAt")
      .order("desc")
      .take(80);
    if (overflow.length > 60) {
      await Promise.all(overflow.slice(60).map((row) => ctx.db.delete(row._id)));
    }
    return { id, deduped: false };
  },
});

/**
 * Dead-row hygiene for churn shelves: drop rotation picks whose asset
 * left the library. Called on settled load with the live asset list —
 * a vanished title must neither gain nor lose rotation points.
 */
export const pruneMissing = mutation({
  args: {
    assetIds: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const alive = new Set(args.assetIds);
    const rows = await ctx.db.query("spotlight_picks").collect();
    const dead = rows.filter((row) => !alive.has(row.assetId));
    await Promise.all(dead.map((row) => ctx.db.delete(row._id)));
    return { pruned: dead.length };
  },
});

/**
 * Frozen hero state — one row per viewer, subscribed realtime, so every
 * tab and device on a profile converges on the same billboard without
 * any browser storage.
 */
export const getState = query({
  args: { userId: v.string(), tab: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const tab = args.tab ?? "home";
    return (
      (await ctx.db
        .query("spotlight_state")
        .withIndex("by_user_tab", (q) =>
          q.eq("userId", args.userId).eq("tab", tab),
        )
        .first()) ??
      // Pre-tab rows carry no tab field — they belong to Home.
      (tab === "home"
        ? await ctx.db
            .query("spotlight_state")
            .withIndex("by_user", (q) => q.eq("userId", args.userId))
            .first()
        : null)
    );
  },
});

export const saveState = mutation({
  args: { userId: v.string(), assetId: v.string(), tab: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const now = Date.now();
    const tab = args.tab ?? "home";
    const existing =
      (await ctx.db
        .query("spotlight_state")
        .withIndex("by_user_tab", (q) =>
          q.eq("userId", args.userId).eq("tab", tab),
        )
        .first()) ??
      (tab === "home"
        ? await ctx.db
            .query("spotlight_state")
            .withIndex("by_user", (q) => q.eq("userId", args.userId))
            .first()
        : null);
    if (existing) {
      await ctx.db.patch(existing._id, { assetId: args.assetId, savedAt: now, tab });
      return { id: existing._id, updated: true };
    }
    const id = await ctx.db.insert("spotlight_state", {
      userId: args.userId,
      assetId: args.assetId,
      savedAt: now,
      tab,
    });
    return { id, updated: false };
  },
});

export const clearState = mutation({
  args: { userId: v.string() },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("spotlight_state")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();
    await Promise.all(rows.map((row) => ctx.db.delete(row._id)));
    return { cleared: rows.length };
  },
});

/**
 * Admin pin channel: the realtime mirror of the backend spotlight.json.
 * Writers update the backend first, then this row — readers subscribe and
 * react instantly instead of waiting on the library poll.
 */
export const getPin = query({
  args: {},
  handler: async (ctx) => {
    return await ctx.db.query("spotlight_pin").first();
  },
});

export const setPin = mutation({
  args: { assetId: v.optional(v.string()), authToken: v.string() },
  handler: async (ctx, args) => {
    // Pinning the global billboard is an admin action — anonymous callers
    // must not be able to headline arbitrary titles for every viewer.
    await requireAdminSession(ctx, args.authToken);
    const existing = await ctx.db.query("spotlight_pin").first();
    if (existing) {
      await ctx.db.patch(existing._id, {
        assetId: args.assetId,
        updatedAt: Date.now(),
      });
      return { id: existing._id, updated: true };
    }
    const id = await ctx.db.insert("spotlight_pin", {
      assetId: args.assetId,
      updatedAt: Date.now(),
    });
    return { id, updated: false };
  },
});
