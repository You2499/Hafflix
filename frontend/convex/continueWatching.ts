import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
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
 * Credit-aware story completion shared by save + list.
 * - Player-reported `ended` always completes.
 * - Credits marked, no post-credits: reaching creditsStart completes.
 * - Credits marked + stingers: completion keys off the LAST stinger end —
 *   closing past a watched stinger rips the title out even with trailing
 *   credits left; an open-ended stinger (no derived end) behaves like the
 *   legacy timeline-end rule. Parking mid-credits with a stinger ahead
 *   never completes.
 * - Unmarked titles keep the legacy positional rule (95% / 30s tail).
 */
function isStoryComplete(args: {
  position_seconds: number;
  duration_seconds: number;
  ended: boolean;
  creditsStart?: number | null;
  hasPostCredits?: boolean;
  stingers?: Array<{ start: number; end?: number }>;
}): boolean {
  const { position_seconds, duration_seconds, ended } = args;
  if (ended) return true;
  if (!(duration_seconds > 0) || position_seconds < 0) return false;
  if (typeof args.creditsStart === "number" && args.creditsStart >= 0) {
    if (args.hasPostCredits) {
      const tail = Math.max(duration_seconds - 1.0, 0);
      const ends = (args.stingers ?? [])
        .filter((s) => s.start >= 0)
        .map((s) => (typeof s.end === "number" && s.end >= s.start ? s.end : tail));
      const lastEnd = ends.length > 0 ? Math.max(...ends) : tail;
      return position_seconds >= lastEnd;
    }
    return position_seconds >= args.creditsStart;
  }
  const remaining = Math.max(0, duration_seconds - position_seconds);
  const fraction = position_seconds / duration_seconds;
  return fraction >= 0.95 || remaining < 30.0;
}

async function creditsForAsset(ctx: MutationCtx | QueryCtx, assetId: string) {
  const movie = await ctx.db
    .query("movies")
    .withIndex("by_assetId", (q) => q.eq("assetId", assetId))
    .first();
  return {
    creditsStart:
      typeof movie?.creditsStart === "number" ? (movie.creditsStart as number) : null,
    hasPostCredits: movie?.hasPostCredits === true,
    stingers: (movie?.postCreditStingers ?? []).filter(
      (s): s is { start: number; end?: number } => typeof s?.start === "number",
    ),
  };
}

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

    // Completion latching: explicit flag, else credit-aware story rule
    // (legacy 95% / 30s tail when the title carries no credits marking).
    const credits = await creditsForAsset(ctx, assetId);
    const isCompleted =
      args.completed === true ||
      isStoryComplete({
        position_seconds,
        duration_seconds,
        ended: false,
        creditsStart: credits.creditsStart,
        hasPostCredits: credits.hasPostCredits,
        stingers: credits.stingers,
      });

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
      // Completion retires the title from the watchlist too — a finished
      // film must not linger as queued. Idempotent: repeat saves re-delete
      // nothing.
      const queued = await ctx.db
        .query("watchlist")
        .withIndex("by_user_asset", (q) =>
          q.eq("userId", userId).eq("assetId", assetId)
        )
        .collect();
      await Promise.all(queued.map((row) => ctx.db.delete(row._id)));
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
 * Credit-marked titles use story completion instead, so a Marvel title
 * parked mid-credits stays resumable until its true end.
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

    const visible = [];
    for (const item of items) {
      if (item.completed) continue;
      if (item.position_seconds <= 30.0) continue;
      const credits = await creditsForAsset(ctx, item.assetId);
      if (credits.creditsStart !== null) {
        if (
          isStoryComplete({
            position_seconds: item.position_seconds,
            duration_seconds: item.duration_seconds,
            ended: false,
            creditsStart: credits.creditsStart,
            hasPostCredits: credits.hasPostCredits,
            stingers: credits.stingers,
          })
        ) {
          continue;
        }
        visible.push(item);
        continue;
      }
      const remaining = item.duration_seconds - item.position_seconds;
      if (item.duration_seconds > 0 && remaining < 30.0) continue;
      if (item.duration_seconds > 0 && item.position_seconds / item.duration_seconds >= 0.95) continue;
      visible.push(item);
    }
    return visible.sort((a, b) => b.updatedAt - a.updatedAt);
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
 * Reset watch time to the beginning (restart flows): zeroes the position
 * and clears completion so rails, resume labels and the player all start
 * from 0 on next play. No-op when no row exists yet.
 */
export const resetProgress = mutation({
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
    if (!existing) return { reset: false };
    await ctx.db.patch(existing._id, {
      position_seconds: 0,
      completed: false,
      updatedAt: Date.now(),
    });
    return { reset: true };
  },
});

/**
 * Dismiss an item from Continue Watching.
 */
export const remove = mutation({  args: {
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
