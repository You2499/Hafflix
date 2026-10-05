import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { Id } from "./_generated/dataModel";
import { hashPassword, verifyPassword } from "./crypto";

/**
 * List all users for the Admin Console.
 * NOTE: Never return password hashes or salts to the client!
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
    username: v.string(),
    password: v.string(),
    role: v.union(v.literal("admin"), v.literal("viewer")),
  },
  handler: async (ctx, args) => {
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

    return {
      userId,
      username: trimmedUsername,
      role: "viewer" as const,
    };
  },
});

/**
 * Self-service password change (User Settings Screen).
 * Validates current password via constant-time comparison before hashing new password.
 */
export const changePassword = mutation({
  args: {
    username: v.string(),
    currentPassword: v.string(),
    newPassword: v.string(),
  },
  handler: async (ctx, args) => {
    const trimmedUsername = args.username.trim().toLowerCase();
    const user = await ctx.db
      .query("users")
      .withIndex("by_username", (q) => q.eq("username", trimmedUsername))
      .first();

    if (!user) {
      throw new Error("User not found");
    }

    if (!user.active) {
      throw new Error("This account is currently disabled");
    }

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
 * Allows modifying username and/or password directly without requiring current password.
 */
export const updateAccount = mutation({
  args: {
    currentUsername: v.string(),
    newUsername: v.optional(v.string()),
    newPassword: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const trimmedCurrent = args.currentUsername.trim().toLowerCase();
    const user = await ctx.db
      .query("users")
      .withIndex("by_username", (q) => q.eq("username", trimmedCurrent))
      .first();

    if (!user) {
      throw new Error("User account not found");
    }

    if (!user.active) {
      throw new Error("This account is currently disabled");
    }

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
    userId: v.id("users"),
    newPassword: v.string(),
  },
  handler: async (ctx, args) => {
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
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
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
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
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

    await ctx.db.delete(user._id);
    return { success: true };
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

    return {
      success: true,
      userId: user._id,
      username: user.username,
      role: user.role,
    };
  },
});
