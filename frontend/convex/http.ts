import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { api } from "./_generated/api";

const http = httpRouter();

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

/**
 * OPTIONS handler for CORS preflight.
 */
http.route({
  path: "/api/save-progress-beacon",
  method: "OPTIONS",
  handler: httpAction(async () => {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }),
});

/**
 * Handle navigator.sendBeacon or fetch keepalive on browser tab close/navigation.
 */
http.route({
  path: "/api/save-progress-beacon",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    try {
      const body = await request.json();
      await ctx.runMutation(api.continueWatching.saveProgress, body);
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Invalid payload";
      return new Response(JSON.stringify({ error: message }), {
        status: 400,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }
  }),
});

/**
 * OPTIONS handler for sync-movie CORS preflight.
 */
http.route({
  path: "/api/sync-movie",
  method: "OPTIONS",
  handler: httpAction(async () => {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }),
});

/**
 * The pipeline sends explicit JSON nulls for unknown fields (including
 * nested qualityBadges), but v.optional() validators accept only
 * undefined-or-present — a null backdropUrl 400s the whole sync and the
 * movie never lands (no publishedAt, no freshness signal). Deep-strip
 * nulls to undefined before validation.
 */
function stripNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripNulls);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== null)
        .map(([k, v]) => [k, stripNulls(v)]),
    );
  }
  return value;
}

/**
 * Authenticated webhook endpoint for the Python backend pipeline / Admin metadata push.
 */
http.route({
  path: "/api/sync-movie",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const authHeader = request.headers.get("Authorization");
    const secret = process.env.CONVEX_SYNC_SECRET || "hafflix-cinema-convex-sync-secret-2026";

    if (!authHeader || authHeader !== `Bearer ${secret}`) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }

    try {
      const body = await request.json();
      const res = await ctx.runMutation(
        api.movies.upsertMovie,
        stripNulls(body) as never,
      );
      return new Response(JSON.stringify({ ok: true, res }), {
        status: 200,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Sync failed";
      return new Response(JSON.stringify({ error: message }), {
        status: 400,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }
  }),
});

/**
 * OPTIONS handler for delete-movie CORS preflight.
 */
http.route({
  path: "/api/delete-movie",
  method: "OPTIONS",
  handler: httpAction(async () => {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }),
});

/**
 * Authenticated webhook endpoint for deleting a movie by assetId from Convex.
 */
http.route({
  path: "/api/delete-movie",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const authHeader = request.headers.get("Authorization");
    const secret = process.env.CONVEX_SYNC_SECRET || "hafflix-cinema-convex-sync-secret-2026";

    if (!authHeader || authHeader !== `Bearer ${secret}`) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }

    try {
      const body = (await request.json()) as { assetId?: string };
      if (!body.assetId) {
        return new Response(JSON.stringify({ error: "assetId required" }), {
          status: 400,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }
      const res = await ctx.runMutation(api.movies.deleteByAssetId, {
        assetId: body.assetId,
      });
      return new Response(JSON.stringify({ ok: true, res }), {
        status: 200,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Delete sync failed";
      return new Response(JSON.stringify({ error: message }), {
        status: 400,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }
  }),
});

/**
 * OPTIONS handler for update-movie-tints CORS preflight.
 */
http.route({
  path: "/api/update-movie-tints",
  method: "OPTIONS",
  handler: httpAction(async () => {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }),
});

/**
 * Authenticated webhook endpoint for updating adaptive tints (posterTint, backdropTint) from pipeline.
 */
http.route({
  path: "/api/update-movie-tints",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const authHeader = request.headers.get("Authorization");
    const secret = process.env.CONVEX_SYNC_SECRET || "hafflix-cinema-convex-sync-secret-2026";

    if (!authHeader || authHeader !== `Bearer ${secret}`) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }

    try {
      const body = (await request.json()) as {
        assetId?: string;
        posterTint?: string;
        backdropTint?: string;
        tintColor?: string;
      };
      if (!body.assetId) {
        return new Response(JSON.stringify({ error: "assetId required" }), {
          status: 400,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }
      const res = await ctx.runMutation(api.movies.updateMovieTints, {
        assetId: body.assetId,
        posterTint: body.posterTint,
        backdropTint: body.backdropTint,
        tintColor: body.tintColor,
      });
      return new Response(JSON.stringify({ ok: true, res }), {
        status: 200,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Update tints failed";
      return new Response(JSON.stringify({ error: message }), {
        status: 400,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }
  }),
});

/**
 * OPTIONS handler for set-credits CORS preflight.
 */
http.route({
  path: "/api/set-credits",
  method: "OPTIONS",
  handler: httpAction(async () => {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }),
});

/**
 * Authenticated webhook endpoint for admin credit-roll marking.
 */
http.route({
  path: "/api/set-credits",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const authHeader = request.headers.get("Authorization");
    const secret = process.env.CONVEX_SYNC_SECRET || "hafflix-cinema-convex-sync-secret-2026";

    if (!authHeader || authHeader !== `Bearer ${secret}`) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }

    try {
      const body = (await request.json()) as {
        assetId?: string;
        creditsStart?: number;
        hasPostCredits?: boolean;
        postCreditsAt?: number;
        postCreditStingers?: Array<{ start: number; end?: number }>;
      };
      if (!body.assetId) {
        return new Response(JSON.stringify({ error: "assetId required" }), {
          status: 400,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }
      const res = await ctx.runMutation(api.movies.setCredits, {
        assetId: body.assetId,
        creditsStart: body.creditsStart,
        hasPostCredits: body.hasPostCredits ?? false,
        postCreditsAt: body.postCreditsAt,
        postCreditStingers: body.postCreditStingers,
      });
      return new Response(JSON.stringify({ ok: true, res }), {
        status: 200,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Set credits failed";
      return new Response(JSON.stringify({ error: message }), {
        status: 400,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }
  }),
});

export default http;
