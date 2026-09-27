import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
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
        active: u.active,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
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
      active: true,
    });

    return { userId, username: trimmedUsername };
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
 * Admin action: delete a user.
 */
export const deleteUser = mutation({
  args: {
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.userId);
    if (!user) throw new Error("User not found");
    await ctx.db.delete(user._id);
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

    // Update last login timestamp
    await ctx.db.patch(user._id, {
      updatedAt: Date.now(),
    });

    return {
      success: true,
      userId: user._id,
      username: user.username,
      role: user.role,
    };
  },
});
