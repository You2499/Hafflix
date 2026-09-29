import type { NextConfig } from "next";

const backendOrigin = process.env.BACKEND_ORIGIN ?? "http://127.0.0.1:8000";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Never ship browser source maps on the public site (:3001 via
  // Cloudflare): client chunks must not leak source code. Server-side
  // maps under .next*/server stay on disk only and 404 over HTTP.
  productionBrowserSourceMaps: false,
  // Prod (:3001) builds into .next-prod via NEXT_DIST_DIR so it never
  // shares output with the dev server (:3000, .next). Sharing one .next
  // dir lets dev's turbopack artifacts clobber the production chunks,
  // which surfaces as `/_next/static/*` 404s + ChunkLoadError on :3001.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  // Allow Cloudflare tunnel hosts in development so `cloudflared tunnel
  // --url http://localhost:3000` serves the library instead of blocking
  // HMR/fonts/API rewrites with cross-origin errors.
  allowedDevOrigins: ["*.devtunnels.ms", "*.inc1.devtunnels.ms"],
  images: {
    // Trimmed to real breakpoints; qualities locked to 75 until
    // transfer-size data justifies more. AVIF preferred, WebP fallback.
    deviceSizes: [640, 768, 1024, 1280, 1536, 1920],
    imageSizes: [32, 48, 64, 96, 128, 256, 384],
    qualities: [75],
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 14400,
    // Artwork URLs carry cache-busting `?v=<mtime>` fingerprints, which the
    // default loader rejects. `search` omitted = any query string allowed;
    // scoped to our own backend-served /media tree plus the brand logo.
    localPatterns: [{ pathname: "/media/**" }, { pathname: "/hafflix-logo.png" }],
  },
  async rewrites() {
    return {
      beforeFiles: [
        {
          source: "/media/:path*",
          destination: `${backendOrigin}/media/:path*`,
        },
      ],
      afterFiles: [
        {
          source: "/api/v3/:path*",
          destination: `${backendOrigin}/api/v3/:path*`,
        },
      ],
    };
  },
};

export default nextConfig;
