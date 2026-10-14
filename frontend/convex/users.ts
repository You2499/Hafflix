import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { v } from "convex/values";
import { Id } from "./_generated/dataModel";
import { hashPassword, verifyPassword } from "./crypto";

/**
 * Server-issued session tokens — the auth backbone.
 *
 * The browser stores ONLY an opaque token. Identity and role are resolved
 * live from the sessions table on every privileged read, so editing browser
 * storage (or replaying another profile's userId/username) grants nothing:
 * without a valid token row there is no identity at all.
 */
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

function newSessionToken(): string {
  // 244 bits of entropy — unguessable bearer credential.
  return `${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, "");
}

async function mintSession(ctx: MutationCtx, userId: string) {
  const now = Date.now();
  const id = await ctx.db.insert("sessions", {
    token: newSessionToken(),
    userId,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });
  const row = await ctx.db.get(id);
  if (!row) throw new Error("Failed to create session");
  return row;
}

/**
 * Max live tokens per profile. Browsers mint one row per sign-in and
 * sessionStorage is tab-scoped, so closed tabs orphan their rows until
 * the 30d TTL — without a cap an active account accumulates dozens.
 */
export const MAX_SESSIONS_PER_USER = 3;

/**
 * Hygiene for one profile: drop its expired rows, then keep only the N
 * most-recent live rows. Returns counts for logging/support display.
 */
export async function pruneSessionsForUser(ctx: MutationCtx, userId: string, keep = MAX_SESSIONS_PER_USER) {
  const now = Date.now();
  const rows = (await ctx.db.query("sessions").collect()).filter((s) => s.userId === userId);
  let expired = 0;
  for (const r of rows) {
    if (r.expiresAt <= now) {
      await ctx.db.delete(r._id);
      expired += 1;
    }
  }
  const live = rows
    .filter((r) => r.expiresAt > now)
    .sort((a, b) => b.createdAt - a.createdAt);
  let capped = 0;
  for (const r of live.slice(keep)) {
    await ctx.db.delete(r._id);
    capped += 1;
  }
  return { expired, capped };
}

/** Resolve the live user behind a token. Null when unknown, expired, or disabled. */
async function getSessionUser(ctx: QueryCtx | MutationCtx, token: string) {
  if (!token) return null;
  const session = await ctx.db
    .query("sessions")
    .withIndex("by_token", (q) => q.eq("token", token))
    .first();
  if (!session || session.expiresAt <= Date.now()) return null;
  try {
    const user = await ctx.db.get(session.userId as Id<"users">);
    if (!user || !user.active) return null;
    return user;
  } catch {
    return null;
  }
}

/** Authorize the calling profile itself (used by self-service mutations). */
export async function requireSessionUser(ctx: MutationCtx, token: string) {
  const user = await getSessionUser(ctx, token);
  if (!user) {
    // Lazily reap the dead row so the table cannot fill with expired tokens.
    const stale = await ctx.db
      .query("sessions")
      .withIndex("by_token", (q) => q.eq("token", token))
      .first();
    if (stale) await ctx.db.delete(stale._id);
    throw new Error("Session expired. Please sign in again.");
  }
  return user;
}

/** Authorize an admin caller. Shared with spotlight.ts (pin channel). */
export async function requireAdminSession(ctx: MutationCtx, token: string) {
  const user = await requireSessionUser(ctx, token);
  if (user.role !== "admin") throw new Error("Admin privileges required.");
  return user;
}

/**
 * List all users for the Admin Console.
 * NOTE: Never return password hashes or salts to the client!
 * NOTE: Kept open for first-run bootstrap + AdminGuard directoryEmpty check
 * + public profile directory. The Admin Users hub must use the gated
 * `adminUsers.adminList` instead so viewer tokens cannot enumerate accounts.
 */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const users = await ctx.db.query("users").collect();
    return users
      .map((u) => ({
        _id: u._id,
        username: u.username,
        role: u.role,
        createdAt: u.createdAt,
        updatedAt: u.updatedAt,
        lastActiveAt: u.lastActiveAt,
        activityCount: u.activityCount,
        active: u.active,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  },
});

/**
 * List top 5 most active profiles for the profile selection screen.
 * Ordered by recency of activity (lastActiveAt ?? updatedAt ?? createdAt) descending,
 * with activityCount as a secondary tiebreak.
 */
export const listTopActive = query({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = args.limit ?? 5;
    const allUsers = await ctx.db.query("users").collect();
    const activeUsers = allUsers.filter((u) => u.active);

    activeUsers.sort((a, b) => {
      const aActivity = a.lastActiveAt ?? a.updatedAt ?? a.createdAt;
      const bActivity = b.lastActiveAt ?? b.updatedAt ?? b.createdAt;
      if (bActivity !== aActivity) {
        return bActivity - aActivity;
      }
      const aScore = a.activityCount ?? 0;
      const bScore = b.activityCount ?? 0;
      if (bScore !== aScore) {
        return bScore - aScore;
      }
      return b.createdAt - a.createdAt;
    });

    return activeUsers.slice(0, limit).map((u) => ({
      _id: u._id,
      username: u.username,
      role: u.role,
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
      lastActiveAt: u.lastActiveAt,
      activityCount: u.activityCount,
      active: u.active,
    }));
  },
});

/**
 * List all active profiles in alphabetical order for the directory & search switcher.
 */
export const listAllActive = query({
  args: {},
  handler: async (ctx) => {
    const allUsers = await ctx.db.query("users").collect();
    return allUsers
      .filter((u) => u.active)
      .map((u) => ({
        _id: u._id,
        username: u.username,
        role: u.role,
        createdAt: u.createdAt,
        updatedAt: u.updatedAt,
        lastActiveAt: u.lastActiveAt,
        activityCount: u.activityCount,
      }))
      .sort((a, b) => a.username.localeCompare(b.username));
  },
});

/**
 * Check if a username is available during profile sign-up.
 */
export const checkUsernameAvailable = query({
  args: {
    username: v.string(),
  },
  handler: async (ctx, args) => {
    const trimmed = args.username.trim().toLowerCase();
    if (!trimmed || trimmed.length < 3) {
      return { available: false, reason: "Must be at least 3 characters" };
    }
    if (trimmed.length > 20) {
      return { available: false, reason: "Cannot exceed 20 characters" };
    }
    if (!/^[a-zA-Z0-9_\-\. ]+$/.test(args.username.trim())) {
      return {
        available: false,
        reason: "Allowed characters: letters, numbers, spaces, and hyphens",
      };
    }
    const existing = await ctx.db
      .query("users")
      .withIndex("by_username", (q) => q.eq("username", trimmed))
      .first();

    return {
      available: !existing,
      reason: existing ? "Username already taken" : undefined,
    };
  },
});

/**
 * Create a new user (Admin provisioned).
 * Passwords are encrypted using PBKDF2-HMAC-SHA256 with 256-bit cryptographic salt and 100,000 iterations.
 */
export const create = mutation({
  args: {
    authToken: v.optional(v.string()),
    username: v.string(),
    password: v.string(),
    role: v.union(v.literal("admin"), v.literal("viewer")),
  },
  handler: async (ctx, args) => {
    // Only a live admin session may provision accounts (and especially the
    // admin role) — the role arg is never trusted from an anonymous caller.
    // Sole exception: an empty user directory (first-run bootstrap), where
    // no token can possibly exist yet — mirroring the /admin bootstrap gate.
    const existingCount = (await ctx.db.query("users").take(1)).length;
    if (existingCount > 0) {
      await requireAdminSession(ctx, args.authToken ?? "");
    } else if (args.role !== "admin") {
      throw new Error("The first provisioned account must be an administrator.");
    }
    const trimmedUsername = args.username.trim().toLowerCase();
    if (!trimmedUsername || trimmedUsername.length < 3) {
      throw new Error("Username must be at least 3 characters long");
    }

    if (!args.password || args.password.length < 8) {
      throw new Error("Password must be at least 8 characters long");
    }

    const existing = await ctx.db
      .query("users")
      .withIndex("by_username", (q) => q.eq("username", trimmedUsername))
      .first();

    if (existing) {
      throw new Error(`User "${trimmedUsername}" already exists`);
    }

    const { hash, salt, iterations } = await hashPassword(args.password);
    const now = Date.now();

    const userId = await ctx.db.insert("users", {
      username: trimmedUsername,
      passwordHash: hash,
      salt,
      iterations,
      role: args.role,
      createdAt: now,
      updatedAt: now,
      lastActiveAt: now,
      activityCount: 1,
      active: true,
    });

    return { userId, username: trimmedUsername };
  },
});

/**
 * Create a viewer profile from the Profile Selector screen.
 * Initializes a new viewer account with full table readiness and zero dummy data.
 */
export const createProfile = mutation({
  args: {
    username: v.string(),
    password: v.string(),
  },
  handler: async (ctx, args) => {
    const trimmedUsername = args.username.trim().toLowerCase();
    if (!trimmedUsername || trimmedUsername.length < 3) {
      throw new Error("Profile name must be at least 3 characters long");
    }

    if (trimmedUsername.length > 20) {
      throw new Error("Profile name cannot exceed 20 characters");
    }

    if (!/^[a-zA-Z0-9_\-\. ]+$/.test(args.username.trim())) {
      throw new Error("Profile name can only contain letters, numbers, spaces, and hyphens");
    }

    if (!args.password || args.password.length < 8) {
      throw new Error("Password must be at least 8 characters long");
    }

    const existing = await ctx.db
      .query("users")
      .withIndex("by_username", (q) => q.eq("username", trimmedUsername))
      .first();

    if (existing) {
      throw new Error(`Profile "${trimmedUsername}" already exists`);
    }

    const { hash, salt, iterations } = await hashPassword(args.password);
    const now = Date.now();

    const userId = await ctx.db.insert("users", {
      username: trimmedUsername,
      passwordHash: hash,
      salt,
      iterations,
      role: "viewer",
      createdAt: now,
      updatedAt: now,
      lastActiveAt: now,
      activityCount: 1,
      active: true,
    });

    const session = await mintSession(ctx, String(userId));

    // New profile, clean slate — still prune defensively (no-op normally).
    await pruneSessionsForUser(ctx, String(userId));

    return {
      userId,
      username: trimmedUsername,
      role: "viewer" as const,
      token: session.token,
    };
  },
});

/**
 * Self-service password change (User Settings Screen).
 * Bound to the caller's own session token — the username is resolved
 * server-side, so one profile can never change another's password.
 */
export const changePassword = mutation({
  args: {
    authToken: v.string(),
    currentPassword: v.string(),
    newPassword: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireSessionUser(ctx, args.authToken);

    const isValid = await verifyPassword(args.currentPassword, user.passwordHash, user.salt);
    if (!isValid) {
      throw new Error("Incorrect current password");
    }

    if (!args.newPassword || args.newPassword.length < 8) {
      throw new Error("New password must be at least 8 characters long");
    }

    const { hash, salt, iterations } = await hashPassword(args.newPassword);
    const now = Date.now();
    await ctx.db.patch(user._id, {
      passwordHash: hash,
      salt,
      iterations,
      updatedAt: now,
      lastActiveAt: now,
    });

    return { success: true };
  },
});

/**
 * Self-service account update (User Settings Screen).
 * Bound to the caller's own session token — renames and password changes
 * apply to the token owner only, never to a client-named account.
 */
export const updateAccount = mutation({
  args: {
    authToken: v.string(),
    newUsername: v.optional(v.string()),
    newPassword: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await requireSessionUser(ctx, args.authToken);

    const now = Date.now();
    const patch: Record<string, any> = {
      updatedAt: now,
      lastActiveAt: now,
    };

    let updatedUsername = user.username;

    // 1. Validate and update username if provided and changed
    if (args.newUsername) {
      const cleanNew = args.newUsername.trim().toLowerCase();
      if (cleanNew !== user.username.toLowerCase()) {
        if (cleanNew.length < 3) {
          throw new Error("Username must be at least 3 characters long");
        }
        if (cleanNew.length > 20) {
          throw new Error("Username cannot exceed 20 characters");
        }
        if (!/^[a-zA-Z0-9_]+$/.test(cleanNew)) {
          throw new Error("Username may only contain letters, numbers, and underscores");
        }

        const existing = await ctx.db
          .query("users")
          .withIndex("by_username", (q) => q.eq("username", cleanNew))
          .first();

        if (existing && existing._id !== user._id) {
          throw new Error(`Username "${cleanNew}" is already taken`);
        }

        patch.username = cleanNew;
        updatedUsername = cleanNew;
      }
    }

    // 2. Validate and update password if provided
    if (args.newPassword) {
      if (args.newPassword.length < 8) {
        throw new Error("New password must be at least 8 characters long");
      }
      const { hash, salt, iterations } = await hashPassword(args.newPassword);
      patch.passwordHash = hash;
      patch.salt = salt;
      patch.iterations = iterations;
    }

    await ctx.db.patch(user._id, patch);

    return {
      success: true,
      username: updatedUsername,
      role: user.role,
      userId: String(user._id),
    };
  },
});

/**
 * Admin action: reset a user's password directly.
 */
export const adminResetPassword = mutation({
  args: {
    authToken: v.string(),
    userId: v.id("users"),
    newPassword: v.string(),
  },
  handler: async (ctx, args) => {
    await requireAdminSession(ctx, args.authToken);
    const user = await ctx.db.get(args.userId);
    if (!user) throw new Error("User not found");

    if (!args.newPassword || args.newPassword.length < 8) {
      throw new Error("Password must be at least 8 characters long");
    }

    const { hash, salt, iterations } = await hashPassword(args.newPassword);
    await ctx.db.patch(user._id, {
      passwordHash: hash,
      salt,
      iterations,
      updatedAt: Date.now(),
    });

    return { success: true };
  },
});

/**
 * Admin action: toggle user active state.
 */
export const toggleActive = mutation({
  args: {
    authToken: v.string(),
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
    await requireAdminSession(ctx, args.authToken);
    const user = await ctx.db.get(args.userId);
    if (!user) throw new Error("User not found");

    await ctx.db.patch(user._id, {
      active: !user.active,
      updatedAt: Date.now(),
    });

    return { active: !user.active };
  },
});

/**
 * Admin action: delete a user and cascade cleanup per-user table rows.
 */
export const deleteUser = mutation({
  args: {
    authToken: v.string(),
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
    await requireAdminSession(ctx, args.authToken);
    const user = await ctx.db.get(args.userId);
    if (!user) throw new Error("User not found");
    const userIdStr = String(user._id);

    // Cascading cleanups across per-user collections
    const watchlistRows = await ctx.db
      .query("watchlist")
      .withIndex("by_user", (q) => q.eq("userId", userIdStr))
      .collect();
    for (const r of watchlistRows) await ctx.db.delete(r._id);

    const continueRows = await ctx.db
      .query("continue_watching")
      .withIndex("by_user", (q) => q.eq("userId", userIdStr))
      .collect();
    for (const r of continueRows) await ctx.db.delete(r._id);

    const historyRows = await ctx.db
      .query("viewing_history")
      .withIndex("by_user", (q) => q.eq("userId", userIdStr))
      .collect();
    for (const r of historyRows) await ctx.db.delete(r._id);

    const spotlightStateRows = await ctx.db
      .query("spotlight_state")
      .withIndex("by_user", (q) => q.eq("userId", userIdStr))
      .collect();
    for (const r of spotlightStateRows) await ctx.db.delete(r._id);

    const spotlightPickRows = await ctx.db
      .query("spotlight_picks")
      .withIndex("by_user_picked", (q) => q.eq("userId", userIdStr))
      .collect();
    for (const r of spotlightPickRows) await ctx.db.delete(r._id);

    const tunerRows = await ctx.db
      .query("tuner_feedback")
      .withIndex("by_user", (q) => q.eq("userId", userIdStr))
      .collect();
    for (const r of tunerRows) await ctx.db.delete(r._id);

    await ctx.db.delete(user._id);
    return { success: true };
  },
});

/**
 * Maintenance: delete every non-admin profile and all of their rows.
 * Guarded by the backend sync secret (same credential as the movie webhooks),
 * never by a user token — the point is wiping profiles, tokens included.
 * Keeps: all admin users (+ their sessions), movies, spotlight pin, and any
 * table without a userId. Also sweeps orphan rows whose userId matches no
 * remaining account, and dead sessions (expired or ownerless).
 */
export const purgeNonAdminUsers = mutation({
  args: {
    secret: v.string(),
  },
  handler: async (ctx, args) => {
    const expected = process.env.CONVEX_SYNC_SECRET || "hafflix-cinema-convex-sync-secret-2026";
    if (!args.secret || args.secret !== expected) {
      throw new Error("Unauthorized.");
    }
    const users = await ctx.db.query("users").collect();
    const victims = users.filter((u) => u.role !== "admin");

    let usersDeleted = 0;
    for (const user of victims) {
      await ctx.db.delete(user._id);
      usersDeleted += 1;
    }

    let rowsDeleted = 0;
    const perUserTables = [
      "watchlist",
      "continue_watching",
      "viewing_history",
      "spotlight_picks",
      "spotlight_state",
      "tuner_feedback",
    ] as const;
    for (const table of perUserTables) {
      // Full wipe, not just orphans: everyone (including kept admins)
      // restarts from zero watch state.
      const rows = await ctx.db.query(table).collect();
      for (const row of rows) {
        await ctx.db.delete(row._id);
        rowsDeleted += 1;
      }
    }

    // Sessions: drop expired rows and anything not owned by a kept admin,
    // so deleted viewers lose their bearer tokens while admins stay signed
    // in untouched.
    const adminIds = new Set(
      (await ctx.db.query("users").collect()).map((u) => String(u._id)),
    );
    let sessionsDeleted = 0;
    const now = Date.now();
    const sessions = await ctx.db.query("sessions").collect();
    for (const session of sessions) {
      if (session.expiresAt <= now || !adminIds.has(session.userId)) {
        await ctx.db.delete(session._id);
        sessionsDeleted += 1;
      }
    }
    return { usersDeleted, rowsDeleted, sessionsDeleted };
  },
});

/**
 * Maintenance mutation: purge any orphaned rows from deleted accounts.
 */
export const cleanupOrphaned = mutation({
  args: {},
  handler: async (ctx) => {
    const validUsers = await ctx.db.query("users").collect();
    const validIds = new Set(validUsers.map((u) => String(u._id)));

    let cleanedCount = 0;

    const wl = await ctx.db.query("watchlist").collect();
    for (const row of wl) {
      if (!validIds.has(row.userId)) {
        await ctx.db.delete(row._id);
        cleanedCount++;
      }
    }

    const cw = await ctx.db.query("continue_watching").collect();
    for (const row of cw) {
      if (!validIds.has(row.userId)) {
        await ctx.db.delete(row._id);
        cleanedCount++;
      }
    }

    const vh = await ctx.db.query("viewing_history").collect();
    for (const row of vh) {
      if (!validIds.has(row.userId)) {
        await ctx.db.delete(row._id);
        cleanedCount++;
      }
    }

    const ss = await ctx.db.query("spotlight_state").collect();
    for (const row of ss) {
      if (!validIds.has(row.userId)) {
        await ctx.db.delete(row._id);
        cleanedCount++;
      }
    }

    const sp = await ctx.db.query("spotlight_picks").collect();
    for (const row of sp) {
      if (row.userId && !validIds.has(row.userId)) {
        await ctx.db.delete(row._id);
        cleanedCount++;
      }
    }

    return { cleanedCount };
  },
});

/**
 * Touch user activity (called when viewing or interacting).
 */
export const touchActivity = mutation({
  args: {
    userId: v.string(),
  },
  handler: async (ctx, args) => {
    try {
      const user = await ctx.db.get(args.userId as Id<"users">);
      if (user) {
        await ctx.db.patch(user._id, {
          lastActiveAt: Date.now(),
          activityCount: (user.activityCount ?? 0) + 1,
        });
      }
    } catch {
      // Non-fatal if userId is not a users Id
    }
  },
});

/**
 * Live identity + role for a bearer token. The ONLY source of truth the
 * client may use for privilege decisions — role is never cached in the
 * browser and never accepted from it.
 */
export const me = query({
  args: {
    token: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await getSessionUser(ctx, args.token);
    if (!user) return null;
    return {
      userId: String(user._id),
      username: user.username,
      role: user.role,
      active: user.active,
    };
  },
});

/**
 * Destroy a session token (sign out). Idempotent — unknown tokens succeed.
 */
export const logout = mutation({
  args: {
    token: v.string(),
  },
  handler: async (ctx, args) => {
    if (!args.token) return { success: true };
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_token", (q) => q.eq("token", args.token))
      .first();
    if (session) await ctx.db.delete(session._id);
    return { success: true };
  },
});

/**
 * Viewer login: verify credentials and return session info.
 * Uses constant-time password comparison via PBKDF2 verification.
 */
export const login = mutation({
  args: {
    username: v.string(),
    password: v.string(),
  },
  handler: async (ctx, args) => {
    const trimmedUsername = args.username.trim().toLowerCase();
    const user = await ctx.db
      .query("users")
      .withIndex("by_username", (q) => q.eq("username", trimmedUsername))
      .first();

    if (!user) {
      throw new Error("Invalid username or password");
    }

    if (!user.active) {
      throw new Error("This account has been disabled. Contact an administrator.");
    }

    const isValid = await verifyPassword(args.password, user.passwordHash, user.salt);
    if (!isValid) {
      throw new Error("Invalid username or password");
    }

    const now = Date.now();
    // Update last login timestamp & activity
    await ctx.db.patch(user._id, {
      updatedAt: now,
      lastActiveAt: now,
      activityCount: (user.activityCount ?? 0) + 1,
    });

    const session = await mintSession(ctx, String(user._id));

    // Every sign-in orphans the previous tab's row (sessionStorage is
    // tab-scoped), so prune here: expired rows go, live rows cap at 10.
    await pruneSessionsForUser(ctx, String(user._id));

    return {
      success: true,
      userId: user._id,
      username: user.username,
      role: user.role,
      token: session.token,
    };
  },
});

/**
 * Maintenance: sweep expired sessions table-wide and enforce the per-user
 * cap. Guarded by the backend sync secret (same credential as the movie
 * webhooks), so it can run headless via `convex run` and future crons —
 * never by a user token.
 */
export const cleanupExpiredSessions = mutation({
  args: {
    secret: v.string(),
  },
  handler: async (ctx, args) => {
    const expected = process.env.CONVEX_SYNC_SECRET || "hafflix-cinema-convex-sync-secret-2026";
    if (!args.secret || args.secret !== expected) {
      throw new Error("Unauthorized.");
    }
    const now = Date.now();
    const sessions = await ctx.db.query("sessions").collect();
    let expired = 0;
    const liveByUser = new Map<string, typeof sessions>();
    for (const s of sessions) {
      if (s.expiresAt <= now) {
        await ctx.db.delete(s._id);
        expired += 1;
      } else {
        const bucket = liveByUser.get(s.userId);
        if (bucket) bucket.push(s);
        else liveByUser.set(s.userId, [s]);
      }
    }
    let capped = 0;
    for (const rows of liveByUser.values()) {
      rows.sort((a, b) => b.createdAt - a.createdAt);
      for (const r of rows.slice(MAX_SESSIONS_PER_USER)) {
        await ctx.db.delete(r._id);
        capped += 1;
      }
    }
    return { expired, capped };
  },
});
