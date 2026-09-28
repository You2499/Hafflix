import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { ConvexClientProvider } from "@/components/providers/ConvexClientProvider";
import { MotionProvider } from "@/components/providers/MotionProvider";
import { AuthGate } from "@/components/auth/AuthGate";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-inter",
  fallback: [
    "-apple-system",
    "BlinkMacSystemFont",
    "SF Pro Text",
    "system-ui",
    "sans-serif",
  ],
});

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
      className={`${inter.variable} bg-[#0A0A0A] text-white`}
      suppressHydrationWarning
    >
      <body className="min-h-screen bg-[#0A0A0A] font-sans text-white antialiased selection:bg-[#E60023]/30 selection:text-white">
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
