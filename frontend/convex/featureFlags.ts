import { mutation, query } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { requireAdminSession } from "./users.js";

/**
 * Feature flags — admin-controlled realtime gates for viewer-facing
 * capabilities (first client: manual quality selection in the player).
 *
 * Model: one global default per key (`feature_flags`), optional per-profile
 * overrides (`feature_flag_overrides`, keyed by the profile's userId).
 * Effective value = override ?? global. Viewers subscribe to `resolve`,
 * so an admin toggle lands live mid-playback with no refresh.
 */

/** Code registry: every flaggable capability must be declared here. */
const FLAG_DEFS = [
  {
    key: "quality-menu",
    name: "Manual quality selection",
    description:
      "Shows an enabled quality button in the player so the viewer can pick a rung manually. Off (default): the button stays visible but disabled and Auto ABR owns the ladder.",
    defaultEnabled: false,
  },
  {
    key: "hafflix-intelligence",
    name: "Hafflix Intelligence",
    description:
      "Shows the Hafflix Intelligence entry in the profile menu and enables its modal (taste profile, top matches, Tuner). Off: the menu entry is removed entirely.",
    defaultEnabled: true,
  },
] as const;

type FlagKey = (typeof FLAG_DEFS)[number]["key"];

function isKnownKey(key: string): key is FlagKey {
  return (FLAG_DEFS as readonly { key: string }[]).some((f) => f.key === key);
}

/** Query-side admin gate (requireAdminSession is MutationCtx-only). */
async function requireAdminQuery(ctx: QueryCtx, authToken: string) {
  const session = await ctx.db
    .query("sessions")
    .withIndex("by_token", (q) => q.eq("token", authToken))
    .first();
  if (!session || session.expiresAt <= Date.now())
    throw new Error("Session expired. Please sign in again.");
  const caller = await ctx.db.get(session.userId as Id<"users">).catch(() => null);
  if (!caller || !caller.active || caller.role !== "admin")
    throw new Error("Admin privileges required.");
  return caller;
}

async function resolveOne(
  ctx: QueryCtx,
  key: string,
  userId: string | null,
): Promise<boolean> {
  const def = (FLAG_DEFS as readonly { key: string; defaultEnabled: boolean }[]).find(
    (f) => f.key === key,
  );
  const fallback = def?.defaultEnabled ?? false;
  if (userId) {
    const override = await ctx.db
      .query("feature_flag_overrides")
      .withIndex("by_flag_user", (q) => q.eq("flagKey", key).eq("userId", userId))
      .first();
    if (override) return override.enabled;
  }
  const global = await ctx.db
    .query("feature_flags")
    .withIndex("by_key", (q) => q.eq("key", key))
    .first();
  return global?.enabled ?? fallback;
}

/**
 * Effective flag values for one profile. Open query (mirrors
 * spotlight.getState): viewers subscribe with their own userId and Convex
 * pushes updates realtime — no token, no refresh.
 */
export const resolve = query({
  args: {
    userId: v.string(),
    keys: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const wanted = (args.keys ?? FLAG_DEFS.map((f) => f.key)).slice(0, 16);
    const out: Record<string, boolean> = {};
    for (const key of wanted) {
      out[key] = await resolveOne(ctx, key, args.userId);
    }
    return out;
  },
});

/** Admin directory: every registered flag with its global value + override count. */
export const list = query({
  args: { authToken: v.string() },
  handler: async (ctx, args) => {
    await requireAdminQuery(ctx, args.authToken);
    return await Promise.all(
      FLAG_DEFS.map(async (def) => {
        const stored = await ctx.db
          .query("feature_flags")
          .withIndex("by_key", (q) => q.eq("key", def.key))
          .first();
        const overrides = await ctx.db
          .query("feature_flag_overrides")
          .withIndex("by_flag", (q) => q.eq("flagKey", def.key))
          .collect();
        return {
          key: def.key,
          name: def.name,
          description: def.description,
          defaultEnabled: def.defaultEnabled,
          enabled: stored?.enabled ?? def.defaultEnabled,
          updatedAt: stored?.updatedAt ?? null,
          overrideCount: overrides.length,
        };
      }),
    );
  },
});

/** Admin: per-profile overrides for one flag, joined with profile names. */
export const overrides = query({
  args: { authToken: v.string(), flagKey: v.string() },
  handler: async (ctx, args) => {
    await requireAdminQuery(ctx, args.authToken);
    if (!isKnownKey(args.flagKey)) throw new Error(`Unknown flag: ${args.flagKey}`);
    const rows = await ctx.db
      .query("feature_flag_overrides")
      .withIndex("by_flag", (q) => q.eq("flagKey", args.flagKey))
      .collect();
    return await Promise.all(
      rows
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(async (row) => {
          let username: string | null = null;
          try {
            const user = await ctx.db.get(row.userId as Id<"users">);
            if (user) username = user.username;
          } catch {
            // unknown / deleted profile — username stays null
          }
          return {
            _id: row._id,
            flagKey: row.flagKey,
            userId: row.userId,
            username,
            enabled: row.enabled,
            updatedAt: row.updatedAt,
          };
        }),
    );
  },
});

/** Admin: set the global default for all profiles without an override. */
export const setGlobal = mutation({
  args: { authToken: v.string(), key: v.string(), enabled: v.boolean() },
  handler: async (ctx, args) => {
    await requireAdminSession(ctx, args.authToken);
    if (!isKnownKey(args.key)) throw new Error(`Unknown flag: ${args.key}`);
    const existing = await ctx.db
      .query("feature_flags")
      .withIndex("by_key", (q) => q.eq("key", args.key))
      .first();
    if (existing) {
      await ctx.db.patch(existing._id, { enabled: args.enabled, updatedAt: Date.now() });
      return { id: existing._id, updated: true };
    }
    const id = await ctx.db.insert("feature_flags", {
      key: args.key,
      enabled: args.enabled,
      updatedAt: Date.now(),
    });
    return { id, updated: false };
  },
});

/** Admin: pin one profile to on/off regardless of the global. Upserts. */
export const setOverride = mutation({
  args: {
    authToken: v.string(),
    key: v.string(),
    userId: v.string(),
    enabled: v.boolean(),
  },
  handler: async (ctx, args) => {
    await requireAdminSession(ctx, args.authToken);
    if (!isKnownKey(args.key)) throw new Error(`Unknown flag: ${args.key}`);
    if (!args.userId) throw new Error("A profile is required.");
    const existing = await ctx.db
      .query("feature_flag_overrides")
      .withIndex("by_flag_user", (q) =>
        q.eq("flagKey", args.key).eq("userId", args.userId),
      )
      .first();
    if (existing) {
      await ctx.db.patch(existing._id, { enabled: args.enabled, updatedAt: Date.now() });
      return { id: existing._id, updated: true };
    }
    const id = await ctx.db.insert("feature_flag_overrides", {
      flagKey: args.key,
      userId: args.userId,
      enabled: args.enabled,
      updatedAt: Date.now(),
    });
    return { id, updated: false };
  },
});

/** Admin: drop a profile's override so it inherits the global again. */
export const clearOverride = mutation({
  args: { authToken: v.string(), key: v.string(), userId: v.string() },
  handler: async (ctx, args) => {
    await requireAdminSession(ctx, args.authToken);
    if (!isKnownKey(args.key)) throw new Error(`Unknown flag: ${args.key}`);
    const existing = await ctx.db
      .query("feature_flag_overrides")
      .withIndex("by_flag_user", (q) =>
        q.eq("flagKey", args.key).eq("userId", args.userId),
      )
      .first();
    if (!existing) return { cleared: false };
    await ctx.db.delete(existing._id);
    return { cleared: true };
  },
});
