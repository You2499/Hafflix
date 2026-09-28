import { mutation, query } from "./_generated/server";
import { v } from "convex/values";

/**
 * Global Spotlight history — which titles headlined the billboard and when.
 * Shared by all viewers (links change constantly, so Convex, never
 * localStorage). The v2 picker penalizes recent picks so the hero rotates.
 */
export const recentPicks = query({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = Math.min(Math.max(args.limit ?? 14, 1), 50);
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
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const dateKey = new Date(now).toISOString().slice(0, 10);
    const existing = await ctx.db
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
