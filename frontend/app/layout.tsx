import type { Metadata, Viewport } from "next";
import { ConvexClientProvider } from "@/components/providers/ConvexClientProvider";
import { MotionProvider } from "@/components/providers/MotionProvider";
import { AuthGate } from "@/components/auth/AuthGate";
import "./globals.css";

// Hafflix Sans (Netflix Sans files, custom family name) is declared with
// plain @font-face in globals.css — four static weights, preloaded below
// for first-paint text.

export const metadata: Metadata = {
  title: "Hafflix",
  description: "Your movies, ready to watch.",
  icons: {
    icon: "/icon.png",
    apple: "/apple-icon.png",
  },
};

export const viewport: Viewport = {
  themeColor: "#0A0A0A",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      className="bg-[#0A0A0A] text-white"
      suppressHydrationWarning
    >
      <head>
        {/* LCP text never blocks on fonts (display:swap in CSS), but
            preloading the two weights used above the fold (Regular 400 +
            Bold 700) cuts FCP/LCP render delay on the tunnel. WOFF2
            (~62 KB) first — 70% smaller than OTF. Light/Medium stay
            lazy-loaded on first use.
            Production-only: on localhost (:3000) the stylesheet beats the
            preload in the same parse tick, so Chrome fires the font request
            first and then flags the preload as "unused" — pure dev-console
            noise with zero functional impact. The tunnel's real latency
            always lets the preload win, which is the only path that needs
            it (localhost loads 62 KB instantly anyway). */}
        {process.env.NODE_ENV === "production" && (
          <>
            <link
              rel="preload"
              href="/fonts/NetflixSans-Regular.woff2"
              as="font"
              type="font/woff2"
              crossOrigin="anonymous"
              fetchPriority="high"
            />
            <link
              rel="preload"
              href="/fonts/NetflixSans-Bold.woff2"
              as="font"
              type="font/woff2"
              crossOrigin="anonymous"
              fetchPriority="high"
            />
          </>
        )}
      </head>
      <body className="min-h-screen bg-[#0A0A0A] font-sans text-white antialiased selection:bg-[#E60023]/30 selection:text-white">
        <MotionProvider><ConvexClientProvider><AuthGate>{children}</AuthGate></ConvexClientProvider></MotionProvider>
      </body>
    </html>
  );
}
