import { mutation, query } from "./_generated/server";
import { v } from "convex/values";

const qualityBadgesValidator = v.object({
  resolution: v.optional(v.string()),
  tierKey: v.optional(v.string()),
  hdr: v.optional(v.string()),
  dolbyVision: v.boolean(),
  audioLabel: v.optional(v.string()),
  audioChannels: v.optional(v.number()),
  fps: v.optional(v.number()),
  languages: v.array(v.string()),
});

/**
 * List all published movies synced from the pipeline.
 */
export const listPublished = query({
  args: {},
  handler: async (ctx) => {
    return await ctx.db
      .query("movies")
      .withIndex("by_publishedAt")
      .order("desc")
      .collect();
  },
});

/**
 * Get a specific movie by its pipeline assetId.
 */
export const getByAssetId = query({
  args: {
    assetId: v.string(),
  },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("movies")
      .withIndex("by_assetId", (q) => q.eq("assetId", args.assetId))
      .first();
  },
});

/**
 * Upsert movie metadata pushed from the backend transcode/publish pipeline or Admin metadata edits.
 */
export const upsertMovie = mutation({
  args: {
    assetId: v.string(),
    title: v.string(),
    synopsis: v.optional(v.string()),
    releaseYear: v.optional(v.number()),
    runtimeMin: v.optional(v.number()),
    genres: v.array(v.string()),
    posterUrl: v.optional(v.string()),
    backdropUrl: v.optional(v.string()),
    durationSeconds: v.number(),
    tintColor: v.optional(v.string()),
    posterTint: v.optional(v.string()),
    backdropTint: v.optional(v.string()),
    titleTreatmentUrl: v.optional(v.string()),
    titleTreatmentSourceUrl: v.optional(v.string()),
    qualityBadges: qualityBadgesValidator,
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("movies")
      .withIndex("by_assetId", (q) => q.eq("assetId", args.assetId))
      .first();

    const effectivePosterTint = args.posterTint ?? args.tintColor;
    const payload = {
      assetId: args.assetId,
      title: args.title,
      synopsis: args.synopsis,
      releaseYear: args.releaseYear,
      runtimeMin: args.runtimeMin,
      genres: args.genres,
      posterUrl: args.posterUrl,
      backdropUrl: args.backdropUrl,
      durationSeconds: args.durationSeconds,
      tintColor: args.tintColor ?? effectivePosterTint,
      posterTint: effectivePosterTint,
      backdropTint: args.backdropTint,
      titleTreatmentUrl: args.titleTreatmentUrl,
      titleTreatmentSourceUrl: args.titleTreatmentSourceUrl,
      qualityBadges: args.qualityBadges,
      publishedAt: existing?.publishedAt ?? Date.now(),
    };

    if (existing) {
      await ctx.db.patch(existing._id, payload);
      return { id: existing._id, action: "updated" };
    } else {
      const id = await ctx.db.insert("movies", payload);
      return { id, action: "inserted" };
    }
  },
});

/**
 * Seed or update adaptive tints (posterTint and/or backdropTint) for a movie in Convex.
 */
export const updateMovieTints = mutation({
  args: {
    assetId: v.string(),
    posterTint: v.optional(v.string()),
    backdropTint: v.optional(v.string()),
    clearBackdropTint: v.optional(v.boolean()),
    tintColor: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const movie = await ctx.db
      .query("movies")
      .withIndex("by_assetId", (q) => q.eq("assetId", args.assetId))
      .first();
    if (!movie) return { updated: false };

    const effectivePoster = args.posterTint ?? args.tintColor;

    if (args.clearBackdropTint && movie.backdropTint !== undefined) {
      const { backdropTint: _removed, ...rest } = movie;
      const nextDoc = {
        ...rest,
        ...(effectivePoster ? { posterTint: effectivePoster, tintColor: effectivePoster } : {}),
      };
      await ctx.db.replace(movie._id, nextDoc);
      return { id: movie._id, updated: true, clearedBackdropTint: true };
    }

    const patch: { posterTint?: string; backdropTint?: string; tintColor?: string } = {};
    if (effectivePoster && (!movie.posterTint || movie.posterTint !== effectivePoster)) {
      patch.posterTint = effectivePoster;
    }
    if (args.backdropTint && (!movie.backdropTint || movie.backdropTint !== args.backdropTint)) {
      patch.backdropTint = args.backdropTint;
    }
    if (effectivePoster && (!movie.tintColor || movie.tintColor !== effectivePoster)) {
      patch.tintColor = effectivePoster;
    }

    if (Object.keys(patch).length > 0) {
      await ctx.db.patch(movie._id, patch);
      return { id: movie._id, updated: true, patch };
    }
    return { updated: false };
  },
});

/**
 * Seed or update adaptive tint color for a movie in Convex (backward compatibility).
 */
export const updateMovieTint = mutation({
  args: {
    assetId: v.string(),
    tintColor: v.string(),
  },
  handler: async (ctx, args) => {
    const movie = await ctx.db
      .query("movies")
      .withIndex("by_assetId", (q) => q.eq("assetId", args.assetId))
      .first();
    if (movie && (!movie.tintColor || movie.tintColor !== args.tintColor || !movie.posterTint)) {
      await ctx.db.patch(movie._id, {
        tintColor: args.tintColor,
        posterTint: movie.posterTint || args.tintColor,
      });
      return { id: movie._id, updated: true };
    }
    return { updated: false };
  },
});

/**
 * Delete a movie by its assetId (for pruning deleted test assets).
 */
export const deleteByAssetId = mutation({
  args: {
    assetId: v.string(),
  },
  handler: async (ctx, args) => {
    const movie = await ctx.db
      .query("movies")
      .withIndex("by_assetId", (q) => q.eq("assetId", args.assetId))
      .first();
    if (movie) {
      await ctx.db.delete(movie._id);
      return { deleted: true };
    }
    return { deleted: false };
  },
});

