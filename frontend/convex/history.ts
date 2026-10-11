import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { Id } from "./_generated/dataModel";

const historyMovieValidator = v.object({
  title: v.string(),
  posterUrl: v.optional(v.string()),
  releaseYear: v.optional(v.number()),
  runtimeMin: v.optional(v.number()),
});

/**
 * List all viewed titles in chronological order (newest playback session first).
 */
export const list = query({
  args: {
    userId: v.string(),
  },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("viewing_history")
      .withIndex("by_user_watched", (q) => q.eq("userId", args.userId))
      .order("desc")
      .collect();
  },
});

/**
 * Explicitly record a viewing session.
 */
export const recordSession = mutation({
  args: {
    userId: v.string(),
    assetId: v.string(),
    position_seconds: v.number(),
    duration_seconds: v.number(),
    completed: v.boolean(),
    qualityBadge: v.optional(v.string()),
    movie: historyMovieValidator,
  },
  handler: async (ctx, args) => {
    // Only record to viewing history when the movie has been completely watched
    if (!args.completed) {
      return;
    }

    const existing = await ctx.db
      .query("viewing_history")
      .withIndex("by_user_asset", (q) =>
        q.eq("userId", args.userId).eq("assetId", args.assetId)
      )
      .first();

    // Lookup movie doc to extract 256d EmbeddingGemma 2 taste vector
    const movieDoc = await ctx.db
      .query("movies")
      .withIndex("by_assetId", (q) => q.eq("assetId", args.assetId))
      .first();
    const movieEmbedding = movieDoc?.embedding;

    if (existing) {
      await ctx.db.patch(existing._id, {
        watchedAt: Date.now(),
        position_seconds: args.position_seconds,
        duration_seconds: args.duration_seconds,
        completed: args.completed || existing.completed,
        sessionCount: existing.sessionCount + 1,
        qualityBadge: args.qualityBadge ?? existing.qualityBadge,
        movie: args.movie,
        ...(movieEmbedding ? { embedding: movieEmbedding } : {}),
      });
    } else {
      await ctx.db.insert("viewing_history", {
        userId: args.userId,
        assetId: args.assetId,
        watchedAt: Date.now(),
        position_seconds: args.position_seconds,
        duration_seconds: args.duration_seconds,
        completed: args.completed,
        sessionCount: 1,
        qualityBadge: args.qualityBadge,
        movie: args.movie,
        ...(movieEmbedding ? { embedding: movieEmbedding } : {}),
      });
    }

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
  },
});

/**
 * Reopen a title for a new screening (Watch Again): flips the audit row
 * back to in-progress with a fresh timestamp instead of leaving a stale
 * completed flag beside a live Continue Watching row. The row's completed
 * flag always reflects the LATEST screening outcome — sessionCount keeps
 * the lifetime count. No-op when the title was never finished.
 */
export const reopen = mutation({
  args: {
    userId: v.string(),
    assetId: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("viewing_history")
      .withIndex("by_user_asset", (q) =>
        q.eq("userId", args.userId).eq("assetId", args.assetId)
      )
      .first();
    if (!existing) return { reopened: false };
    await ctx.db.patch(existing._id, {
      completed: false,
      watchedAt: Date.now(),
    });
    return { reopened: true };
  },
});

/**
 * Remove an individual title from viewing history.
 */
export const remove = mutation({  args: {
    userId: v.string(),
    assetId: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("viewing_history")
      .withIndex("by_user_asset", (q) =>
        q.eq("userId", args.userId).eq("assetId", args.assetId)
      )
      .first();
    if (existing) {
      await ctx.db.delete(existing._id);
    }
  },
});

/**
 * Clear the entire viewing history for a user.
 */
export const clearAll = mutation({
  args: {
    userId: v.string(),
  },
  handler: async (ctx, args) => {
    const items = await ctx.db
      .query("viewing_history")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();

    for (const item of items) {
      await ctx.db.delete(item._id);
    }
  },
});
