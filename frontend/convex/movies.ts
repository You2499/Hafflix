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
    titleTreatmentDisplay: v.optional(
      v.object({
        scale: v.number(),
        x: v.optional(v.number()),
        y: v.optional(v.number()),
        w: v.optional(v.number()),
        rot: v.optional(v.number()),
      })
    ),
    qualityBadges: qualityBadgesValidator,
    embedding: v.optional(v.array(v.float64())),
    thematicRails: v.optional(v.array(v.string())),
    spotlightChips: v.optional(
      v.array(
        v.object({
          text: v.string(),
          icon: v.string(),
        })
      )
    ),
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
      titleTreatmentUrl: args.titleTreatmentUrl ?? existing?.titleTreatmentUrl,
      titleTreatmentSourceUrl: args.titleTreatmentSourceUrl ?? existing?.titleTreatmentSourceUrl,
      titleTreatmentDisplay: args.titleTreatmentDisplay ?? existing?.titleTreatmentDisplay,
      qualityBadges: args.qualityBadges,
      publishedAt: existing?.publishedAt ?? Date.now(),
      embedding: args.embedding ?? existing?.embedding,
      thematicRails: args.thematicRails ?? existing?.thematicRails,
      spotlightChips: args.spotlightChips ?? existing?.spotlightChips,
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
 * Set or clear credit-roll marking for a title (admin credit section).
 * creditsStart undefined clears the marking; hasPostCredits always stored.
 */
export const setCredits = mutation({
  args: {
    assetId: v.string(),
    creditsStart: v.optional(v.number()),
    hasPostCredits: v.boolean(),
    postCreditsAt: v.optional(v.number()),
    postCreditStingers: v.optional(
      v.array(v.object({ start: v.number(), end: v.optional(v.number()) })),
    ),
  },
  handler: async (ctx, args) => {
    const movie = await ctx.db
      .query("movies")
      .withIndex("by_assetId", (q) => q.eq("assetId", args.assetId))
      .first();
    if (!movie) return { updated: false };
    if (args.creditsStart !== undefined) {
      if (!(args.creditsStart >= 0)) throw new Error("creditsStart must be non-negative");
      const stingers = (args.postCreditStingers ?? []).filter((s) => s.start >= 0);
      if (stingers.length !== (args.postCreditStingers ?? []).length) {
        throw new Error("postCreditStingers must hold non-negative seconds");
      }
      for (const s of stingers) {
        if (s.end !== undefined && !(s.end >= s.start)) {
          throw new Error("stinger end must not precede its start");
        }
      }
      // Conditional spread: an absent list leaves any stored value alone.
      await ctx.db.patch(movie._id, {
        creditsStart: args.creditsStart,
        hasPostCredits: args.hasPostCredits,
        ...(args.postCreditStingers !== undefined
          ? {
              postCreditStingers: [...stingers]
                .sort((a, b) => a.start - b.start)
                .map((s) => ({ start: s.start, ...(s.end !== undefined ? { end: s.end } : {}) })),
            }
          : {}),
      });
    } else {
      // Clearing: drop all credit fields, keep the flag as passed.
      const next = { ...movie, hasPostCredits: args.hasPostCredits };
      delete next.creditsStart;
      delete next.postCreditsAt;
      delete next.postCreditStingers;
      await ctx.db.replace(movie._id, next);
    }
    return { updated: true };
  },
});

/**
 * Delete a movie by its assetId — full cascade across every per-title
 * collection, so a purged title vanishes from the shelf, rails, resume,
 * history, rotation and pins instead of haunting viewers as ghost rows
 * with stale snapshots. Invoked by the backend purge webhook
 * (DELETE /api/v3/database/assets), which is the single supported
 * title-deletion path.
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
    }

    let removed = 0;
    // viewing_history is explicitly preserved across title purges so the viewer's
    // lifetime watch audit and 256d taste vectors survive high-churn library rotations.
    const tables = [
      "watchlist",
      "continue_watching",
      "spotlight_picks",
      "spotlight_state",
    ] as const;
    for (const table of tables) {
      const rows = await ctx.db
        .query(table)
        .withIndex("by_assetId", (q) => q.eq("assetId", args.assetId))
        .collect();
      await Promise.all(rows.map((row) => ctx.db.delete(row._id)));
      removed += rows.length;
    }

    // A pin pointing at the purged title would headline a dead asset for
    // every viewer — clear it back to auto-curation instead.
    const pin = await ctx.db.query("spotlight_pin").first();
    let pinCleared = false;
    if (pin && pin.assetId === args.assetId) {
      await ctx.db.patch(pin._id, { assetId: undefined, updatedAt: Date.now() });
      pinCleared = true;
    }
    return { deleted: Boolean(movie), removedRows: removed, pinCleared };
  },
});

/**
 * Update posterUrl for a movie in Convex.
 */
export const updateMoviePosterUrl = mutation({
  args: {
    assetId: v.string(),
    posterUrl: v.string(),
  },
  handler: async (ctx, args) => {
    const movie = await ctx.db
      .query("movies")
      .withIndex("by_assetId", (q) => q.eq("assetId", args.assetId))
      .first();
    if (!movie) return { updated: false };
    await ctx.db.patch(movie._id, { posterUrl: args.posterUrl });
    return { id: movie._id, updated: true };
  },
});

