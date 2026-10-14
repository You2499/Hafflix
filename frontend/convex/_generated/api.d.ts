/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as adminUsers from "../adminUsers.js";
import type * as continueWatching from "../continueWatching.js";
import type * as crypto from "../crypto.js";
import type * as featureFlags from "../featureFlags.js";
import type * as history from "../history.js";
import type * as http from "../http.js";
import type * as liveStats from "../liveStats.js";
import type * as movies from "../movies.js";
import type * as playback from "../playback.js";
import type * as spotlight from "../spotlight.js";
import type * as tuner from "../tuner.js";
import type * as tunnel from "../tunnel.js";
import type * as users from "../users.js";
import type * as watchlist from "../watchlist.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  adminUsers: typeof adminUsers;
  continueWatching: typeof continueWatching;
  crypto: typeof crypto;
  featureFlags: typeof featureFlags;
  history: typeof history;
  http: typeof http;
  liveStats: typeof liveStats;
  movies: typeof movies;
  playback: typeof playback;
  spotlight: typeof spotlight;
  tuner: typeof tuner;
  tunnel: typeof tunnel;
  users: typeof users;
  watchlist: typeof watchlist;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
