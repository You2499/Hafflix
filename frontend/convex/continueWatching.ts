import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { Id } from "./_generated/dataModel";

const movieSnapshotValidator = v.object({
  title: v.string(),
  posterUrl: v.optional(v.string()),
  backdropUrl: v.optional(v.string()),
  releaseYear: v.optional(v.number()),
  runtimeMin: v.optional(v.number()),
  synopsis: v.optional(v.string()),
});

/**
 * Save or update watch progress.
 * Cadence: every 20s or immediate on pause, seek, ended, and tab close.
 */
export const saveProgress = mutation({
  args: {
    userId: v.string(),
    assetId: v.string(),
    position_seconds: v.number(),
    duration_seconds: v.number(),
    completed: v.optional(v.boolean()),
    movie: movieSnapshotValidator,
  },
  handler: async (ctx, args) => {
    const { userId, assetId, position_seconds, duration_seconds } = args;

    if (!Number.isFinite(position_seconds) || !Number.isFinite(duration_seconds)) {
      return;
    }

    // Mathematical Completion Latching:
    // 1. Explicit completion flag
    // 2. 95%+ of video watched
    // 3. Less than 30s remaining
    const remaining = Math.max(0, duration_seconds - position_seconds);
    const fraction = duration_seconds > 0 ? position_seconds / duration_seconds : 0;
    const isCompleted =
      args.completed === true ||
      fraction >= 0.95 ||
      (duration_seconds > 0 && remaining < 30.0);

    const existing = await ctx.db
      .query("continue_watching")
      .withIndex("by_user_asset", (q) =>
        q.eq("userId", userId).eq("assetId", assetId)
      )
      .first();

    // Prevent immediate bounce (< 1s) from overwriting an established resume point
    if (!isCompleted && position_seconds < 1.0 && existing) {
      return;
    }

    const payload = {
      userId,
      assetId,
      position_seconds: Math.max(0, position_seconds),
      duration_seconds: Math.max(0.001, duration_seconds),
      completed: isCompleted,
      updatedAt: Date.now(),
      movie: args.movie,
    };

    if (existing) {
      await ctx.db.patch(existing._id, payload);
    } else {
      await ctx.db.insert("continue_watching", payload);
    }

    // Touch user activity timestamp
    try {
      const user = await ctx.db.get(userId as unknown as Id<"users">);
      if (user) {
        await ctx.db.patch(user._id, {
          lastActiveAt: Date.now(),
          activityCount: (user.activityCount ?? 0) + 1,
        });
      }
    } catch {
      // Non-fatal if userId is an external anonymous string
    }

    // Only record to viewing history when the movie is fully completed
    if (isCompleted) {
      const historyItem = await ctx.db
        .query("viewing_history")
        .withIndex("by_user_asset", (q) =>
          q.eq("userId", userId).eq("assetId", assetId)
        )
        .first();

      const historyMovie = {
        title: args.movie.title,
        posterUrl: args.movie.posterUrl,
        releaseYear: args.movie.releaseYear,
        runtimeMin: args.movie.runtimeMin,
      };

      if (historyItem) {
        await ctx.db.patch(historyItem._id, {
          watchedAt: Date.now(),
          position_seconds: Math.max(0, position_seconds),
          duration_seconds: Math.max(0.001, duration_seconds),
          completed: true,
          sessionCount: historyItem.sessionCount + 1,
          movie: historyMovie,
        });
      } else {
        await ctx.db.insert("viewing_history", {
          userId,
          assetId,
          watchedAt: Date.now(),
          position_seconds: Math.max(0, position_seconds),
          duration_seconds: Math.max(0.001, duration_seconds),
          completed: true,
          sessionCount: 1,
          movie: historyMovie,
        });
      }
    }
  },
});

/**
 * List active resumable titles for Continue Watching shelf.
 * Invariants: Not completed, position > 30s, remaining >= 30s, fraction < 95%.
 */
export const list = query({
  args: {
    userId: v.string(),
  },
  handler: async (ctx, args) => {
    const items = await ctx.db
      .query("continue_watching")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();

    return items
      .filter((item) => {
        if (item.completed) return false;
        if (item.position_seconds <= 30.0) return false;
        const remaining = item.duration_seconds - item.position_seconds;
        if (item.duration_seconds > 0 && remaining < 30.0) return false;
        if (item.duration_seconds > 0 && item.position_seconds / item.duration_seconds >= 0.95) return false;
        return true;
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  },
});

/**
 * Get saved watch progress for player hydration.
 */
export const getProgress = query({
  args: {
    userId: v.string(),
    assetId: v.string(),
  },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("continue_watching")
      .withIndex("by_user_asset", (q) =>
        q.eq("userId", args.userId).eq("assetId", args.assetId)
      )
      .first();
  },
});

/**
 * Dismiss an item from Continue Watching.
 */
export const remove = mutation({
  args: {
    userId: v.string(),
    assetId: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("continue_watching")
      .withIndex("by_user_asset", (q) =>
        q.eq("userId", args.userId).eq("assetId", args.assetId)
      )
      .first();
    if (existing) {
      await ctx.db.patch(existing._id, {
        completed: true,
        updatedAt: Date.now(),
      });
    }
  },
});

/**
 * Restore an item back to Continue Watching.
 */
export const restore = mutation({
  args: {
    userId: v.string(),
    assetId: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("continue_watching")
      .withIndex("by_user_asset", (q) =>
        q.eq("userId", args.userId).eq("assetId", args.assetId)
      )
      .first();
    if (existing) {
      await ctx.db.patch(existing._id, {
        completed: false,
        updatedAt: Date.now(),
      });
    }
  },
});
