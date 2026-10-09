import { mutation } from "./_generated/server";
import { v } from "convex/values";
import { requireSessionUser } from "./users.js";

const TICKET_TTL_MS = 6 * 60 * 60 * 1000;

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sign(payload: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload),
  );
  return base64Url(new Uint8Array(signature));
}

/**
 * Mint a short-lived bearer ticket for movie media delivery.
 *
 * The browser never learns the signing secret. Convex validates the real
 * Hafflix session first, then returns an opaque ticket that FastAPI can
 * verify locally for every HLS request without querying Convex per segment.
 * Fail-closed: a missing HAFFLIX_PLAYBACK_SECRET throws instead of falling
 * back to any other secret.
 */
export const createTicket = mutation({
  args: {
    authToken: v.string(),
    assetId: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireSessionUser(ctx, args.authToken);

    const secret = process.env.HAFFLIX_PLAYBACK_SECRET;

    if (!secret) {
      throw new Error("Playback signing secret is not configured.");
    }

    const movie = await ctx.db
      .query("movies")
      .withIndex("by_assetId", (q) => q.eq("assetId", args.assetId))
      .first();

    if (!movie && user.role !== "admin") {
      throw new Error("Asset is not published or does not exist.");
    }

    const issuedAt = Date.now();
    const expiresAt = issuedAt + TICKET_TTL_MS;
    const payload = JSON.stringify({
      v: 1,
      scope: "playback",
      assetId: args.assetId,
      userId: String(user._id),
      iat: issuedAt,
      exp: expiresAt,
    });

    const encodedPayload = base64Url(new TextEncoder().encode(payload));
    const signature = await sign(encodedPayload, secret);

    return {
      ticket: `${encodedPayload}.${signature}`,
      expiresAt,
    };
  },
});
