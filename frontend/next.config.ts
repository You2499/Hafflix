import type { NextConfig } from "next";

const backendOrigin = process.env.BACKEND_ORIGIN ?? "http://127.0.0.1:8000";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  compress: false,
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
    // Artwork srcs are RELATIVE (/media/...), so the tunnel hostname never
    // enters the optimizer cache key — rotating Cloudflare tunnels is safe.
    // The optimizer fetches the original once through the /media rewrite,
    // resizes to the requested width as WebP, and keeps the result on disk
    // (<distDir>/cache/images). Content changes bust it via the `?v=<mtime>`
    // query the backend appends to every mutable artwork URL.
    localPatterns: [{ pathname: "/media/**" }],
    formats: ["image/webp"],
    // Unversioned legacy URLs re-check the backend at most hourly; versioned
    // URLs inherit the backend's 1-day max-age.
    minimumCacheTTL: 3600,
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
