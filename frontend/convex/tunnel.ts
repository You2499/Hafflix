import { mutation, query } from "./_generated/server";
import { v } from "convex/values";

/**
 * Get current active Cloudflare tunnel URL.
 */
export const getActive = query({
  args: {},
  handler: async (ctx) => {
    return await ctx.db.query("tunnel").order("desc").first();
  },
});

/**
 * Record active Cloudflare tunnel URL emitted by cloudflared.
 * Single row, upserted on launch or reconnect.
 */
export const setActive = mutation({
  args: {
    url: v.string(),
    status: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db.query("tunnel").first();
    const now = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, {
        url: args.url,
        status: args.status ?? "live",
        updatedAt: now,
      });
      return existing._id;
    }
    return await ctx.db.insert("tunnel", {
      url: args.url,
      status: args.status ?? "live",
      updatedAt: now,
    });
  },
});
