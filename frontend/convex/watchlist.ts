import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { Id } from "./_generated/dataModel";

const movieValidator = v.object({
  title: v.string(),
  posterUrl: v.optional(v.string()),
  backdropUrl: v.optional(v.string()),
  releaseYear: v.optional(v.number()),
  runtimeMin: v.optional(v.number()),
  synopsis: v.optional(v.string()),
  genres: v.array(v.string()),
});

/**
 * List all titles currently saved in the user's watchlist, newest first.
 */
export const list = query({
  args: {
    userId: v.string(),
  },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("watchlist")
      .withIndex("by_user_added", (q) => q.eq("userId", args.userId))
      .order("desc")
      .collect();
  },
});

/**
 * Get the total count of items in the user's watchlist (for Masthead badge).
 */
export const count = query({
  args: {
    userId: v.string(),
  },
  handler: async (ctx, args) => {
    const items = await ctx.db
      .query("watchlist")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();
    return items.length;
  },
});

/**
 * Check whether a specific asset is already bookmarked in the user's watchlist.
 */
export const isInWatchlist = query({
  args: {
    userId: v.string(),
    assetId: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("watchlist")
      .withIndex("by_user_asset", (q) =>
        q.eq("userId", args.userId).eq("assetId", args.assetId)
      )
      .first();
    return existing !== null;
  },
});

/**
 * Toggle a movie in or out of the user's watchlist.
 */
export const toggle = mutation({
  args: {
    userId: v.string(),
    assetId: v.string(),
    movie: movieValidator,
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("watchlist")
      .withIndex("by_user_asset", (q) =>
        q.eq("userId", args.userId).eq("assetId", args.assetId)
      )
      .first();

    // Touch user activity timestamp
    try {
      const user = await ctx.db.get(args.userId as unknown as Id<"users">);
      if (user) {
        await ctx.db.patch(user._id, {
          lastActiveAt: Date.now(),
          activityCount: (user.activityCount ?? 0) + 1,
        });
      }
    } catch {
      // Non-fatal
    }

    if (existing) {
      await ctx.db.delete(existing._id);
      return { inWatchlist: false };
    } else {
      await ctx.db.insert("watchlist", {
        userId: args.userId,
        assetId: args.assetId,
        addedAt: Date.now(),
        movie: args.movie,
      });
      return { inWatchlist: true };
    }
  },
});

/**
 * Explicitly remove an item from the user's watchlist.
 */
export const remove = mutation({
  args: {
    userId: v.string(),
    assetId: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("watchlist")
      .withIndex("by_user_asset", (q) =>
        q.eq("userId", args.userId).eq("assetId", args.assetId)
      )
      .first();
    if (existing) {
      await ctx.db.delete(existing._id);
    }
  },
});
