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
      <body className="min-h-screen bg-[#0A0A0A] font-sans text-white antialiased selection:bg-[#E60023]/30 selection:text-white">
        <link
          rel="preload"
          href="/fonts/NetflixSans-Regular.otf"
          as="font"
          type="font/otf"
          crossOrigin="anonymous"
        />
        <link
          rel="preload"
          href="/fonts/NetflixSans-Bold.otf"
          as="font"
          type="font/otf"
          crossOrigin="anonymous"
        />
        {/* Synchronous session sniff: runs during HTML parse, before first
            paint, so the pre-hydration veil paints the right canvas —
            returning sessions go neutral (main refresh never flashes red),
            everyone else gets the brand wash. No bundle, no hydration. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var s=null;try{s=localStorage.getItem("hafflix:session")}catch(e){}if(s){document.documentElement.setAttribute("data-had-session","1")}}catch(e){}`,
          }}
        />
        <MotionProvider><ConvexClientProvider><AuthGate>{children}</AuthGate></ConvexClientProvider></MotionProvider>
      </body>
    </html>
  );
}
