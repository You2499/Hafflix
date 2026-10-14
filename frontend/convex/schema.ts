import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  // 1. Published Movies (Synced from Backend Pipeline)
  movies: defineTable({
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
    qualityBadges: v.object({
      resolution: v.optional(v.string()),
      tierKey: v.optional(v.string()),
      hdr: v.optional(v.string()),
      dolbyVision: v.boolean(),
      audioLabel: v.optional(v.string()),
      audioChannels: v.optional(v.number()),
      fps: v.optional(v.number()),
      languages: v.array(v.string()),
    }),
    publishedAt: v.number(),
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
    // Credit-roll awareness (admin-marked, analysis-suggested): reaching
    // creditsStart counts as story-complete — unless hasPostCredits is set,
    // in which case only the true timeline end completes the title.
    // postCreditsAt is recorded truth (admin jump target), never a rule input.
    creditsStart: v.optional(v.number()),
    hasPostCredits: v.optional(v.boolean()),
    postCreditsAt: v.optional(v.number()),
    // Stinger spans (seconds, ascending): admin-marked starts with
    // analysis-derived ends (open end = runs to the timeline tail).
    // Recorded truth for the admin; the completion rule keys off the last
    // span end (see continueWatching).
    postCreditStingers: v.optional(
      v.array(v.object({ start: v.number(), end: v.optional(v.number()) })),
    ),
  })
    .index("by_assetId", ["assetId"])
    .index("by_publishedAt", ["publishedAt"]),

  // 2. Watchlist (User Bookmarks with Denormalized Metadata)
  watchlist: defineTable({
    userId: v.string(),
    assetId: v.string(),
    addedAt: v.number(),
    movie: v.object({
      title: v.string(),
      posterUrl: v.optional(v.string()),
      backdropUrl: v.optional(v.string()),
      releaseYear: v.optional(v.number()),
      runtimeMin: v.optional(v.number()),
      synopsis: v.optional(v.string()),
      genres: v.array(v.string()),
    }),
  })
    .index("by_user", ["userId"])
    .index("by_user_asset", ["userId", "assetId"])
    .index("by_user_added", ["userId", "addedAt"])
    .index("by_assetId", ["assetId"]),

  // 3. Continue Watching (Active Resumable Titles)
  continue_watching: defineTable({
    userId: v.string(),
    assetId: v.string(),
    position_seconds: v.number(),
    duration_seconds: v.number(),
    completed: v.boolean(),
    updatedAt: v.number(),
    movie: v.object({
      title: v.string(),
      posterUrl: v.optional(v.string()),
      backdropUrl: v.optional(v.string()),
      releaseYear: v.optional(v.number()),
      runtimeMin: v.optional(v.number()),
      synopsis: v.optional(v.string()),
    }),
  })
    .index("by_user", ["userId"])
    .index("by_user_asset", ["userId", "assetId"])
    .index("by_updated_at", ["updatedAt"])
    .index("by_assetId", ["assetId"]),

  // 4. Viewing History (Chronological Lifetime Audit Trail)
  viewing_history: defineTable({
    userId: v.string(),
    assetId: v.string(),
    watchedAt: v.number(),
    position_seconds: v.number(),
    duration_seconds: v.number(),
    completed: v.boolean(),
    sessionCount: v.number(),
    qualityBadge: v.optional(v.string()),
    embedding: v.optional(v.array(v.float64())),
    movie: v.object({
      title: v.string(),
      posterUrl: v.optional(v.string()),
      releaseYear: v.optional(v.number()),
      runtimeMin: v.optional(v.number()),
    }),
  })
    .index("by_user", ["userId"])
    .index("by_user_watched", ["userId", "watchedAt"])
    .index("by_user_asset", ["userId", "assetId"])
    .index("by_assetId", ["assetId"]),

  // 5. Users & Credentials (Admin Provisioning & Viewer Settings)
  users: defineTable({
    username: v.string(),
    passwordHash: v.string(), // Hex string of PBKDF2 derived key
    salt: v.string(),         // Hex string of 256-bit cryptographic salt
    iterations: v.number(),   // 100,000 iterations
    role: v.union(v.literal("admin"), v.literal("viewer")),
    createdAt: v.number(),
    updatedAt: v.number(),
    active: v.boolean(),
    lastActiveAt: v.optional(v.number()),
    activityCount: v.optional(v.number()),
  })
    .index("by_username", ["username"])
    .index("by_role", ["role"]),

  // 6. Spotlight history (per-viewer hero rotation — every profile gets
  // its own billboard; userId optional so pre-existing global rows stay
  // valid and are simply ignored by per-viewer queries).
  spotlight_picks: defineTable({
    assetId: v.string(),
    pickedAt: v.number(),
    dateKey: v.string(),
    userId: v.optional(v.string()),
  })
    .index("by_pickedAt", ["pickedAt"])
    .index("by_date_asset", ["dateKey", "assetId"])
    .index("by_user_picked", ["userId", "pickedAt"])
    .index("by_user_date_asset", ["userId", "dateKey", "assetId"])
    .index("by_assetId", ["assetId"]),

  // 7. Spotlight hero state (per-viewer frozen billboard — the realtime
  // source of truth that replaces browser localStorage, so every tab and
  // device on a profile converges on one hero). Scoped per tab so Home,
  // Shows and Movies headline independently (tab omitted = home).
  spotlight_state: defineTable({
    userId: v.string(),
    assetId: v.string(),
    savedAt: v.number(),
    tab: v.optional(v.string()),
  })
    .index("by_user", ["userId"])
    .index("by_user_tab", ["userId", "tab"])
    .index("by_assetId", ["assetId"]),

  // 8. Admin spotlight pin (global manual override). Mirrors the backend
  // spotlight.json so the billboard reacts realtime instead of waiting on
  // the 30s library poll — single row, last write wins.
  spotlight_pin: defineTable({
    assetId: v.optional(v.string()),
    updatedAt: v.number(),
  }),

  // 9. Session tokens (server-issued bearer credentials — the ONLY secret
  // the browser stores). Identity AND role are always resolved live from
  // this mapping, never from client-cached snapshots, so editing browser
  // storage cannot escalate privileges or impersonate another profile.
  sessions: defineTable({
    token: v.string(),
    userId: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
  }).index("by_token", ["token"]),

  // 10. Live Tunnel Gateway (Cloudflare Anycast edge URL synced by start.sh)
  // Powers permanent zero-config redirect via https://sensible-lark-802.convex.site/
  tunnel: defineTable({
    url: v.string(),
    updatedAt: v.number(),
    status: v.string(),
  }),

  // 11. Feature flags (admin-controlled realtime gates, e.g. manual quality
  // selection). Global default per key; per-profile overrides win over the
  // global. Players subscribe via `featureFlags.resolve` so an admin toggle
  // applies live mid-playback with no refresh.
  feature_flags: defineTable({
    key: v.string(),
    enabled: v.boolean(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  // 12. Per-profile feature flag overrides (userId = profile id from
  // getViewerId / sessions; "all" is never stored here — global lives above).
  feature_flag_overrides: defineTable({
    flagKey: v.string(),
    userId: v.string(),
    enabled: v.boolean(),
    updatedAt: v.number(),
  })
    .index("by_flag_user", ["flagKey", "userId"])
    .index("by_flag", ["flagKey"])
    .index("by_user", ["userId"]),

  // 13. Live troubleshooting pulls (admin-initiated, viewer-streamed).
  // An admin "pulls" a viewer's Stats-for-Nerds: a short-lived pull session
  // is created, the viewer's player streams snapshots ONLY while a session
  // is active (never periodic background telemetry), and the admin releases
  // it when done. Snapshots are JSON strings (opaque to the index).
  stats_pulls: defineTable({
    userId: v.string(),
    adminId: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
    active: v.boolean(),
  })
    .index("by_user", ["userId"])
    .index("by_user_active", ["userId", "active"]),
  viewer_stats: defineTable({
    userId: v.string(),
    payload: v.string(),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),

  // 14. Tuner feedback (explicit Like / Not for Me on TMDB discovery cards).
  // Separate from catalog taste (completed/viewing_history): votes surface
  // ONLY in the Tuner deck display + Acquisition Radar demand — never in
  // hero/matches/spotlight scoring.
  tuner_feedback: defineTable({
    userId: v.string(),
    tmdbId: v.number(),
    title: v.string(),
    posterUrl: v.optional(v.string()),
    signal: v.union(v.literal("like"), v.literal("not")),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_tmdb", ["tmdbId"])
    .index("by_user_tmdb", ["userId", "tmdbId"])
    .index("by_user_updated", ["userId", "updatedAt"]),
});
