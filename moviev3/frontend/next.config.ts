import type { NextConfig } from "next";

const backendOrigin = process.env.BACKEND_ORIGIN ?? "http://127.0.0.1:8000";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Allow Cloudflare tunnel hosts in development so `cloudflared tunnel
  // --url http://localhost:3000` serves the library instead of blocking
  // HMR/fonts/API rewrites with cross-origin errors.
  allowedDevOrigins: ["*.trycloudflare.com"],
  images: {
    // Trimmed to real breakpoints; qualities locked to 75 until
    // transfer-size data justifies more. AVIF preferred, WebP fallback.
    deviceSizes: [640, 768, 1024, 1280, 1536, 1920],
    imageSizes: [32, 48, 64, 96, 128, 256, 384],
    qualities: [75],
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 14400,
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
