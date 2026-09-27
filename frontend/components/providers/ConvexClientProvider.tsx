"use client";

import { ReactNode, useMemo } from "react";
import { ConvexProvider, ConvexReactClient } from "convex/react";

const FALLBACK_CONVEX_URL = "https://sensible-lark-802.convex.cloud";

export function ConvexClientProvider({ children }: { children: ReactNode }) {
  const convex = useMemo(() => {
    const rawUrl = process.env.NEXT_PUBLIC_CONVEX_URL || FALLBACK_CONVEX_URL;
    const cleanUrl = rawUrl.replace(/\/$/, "");
    return new ConvexReactClient(cleanUrl);
  }, []);

  return <ConvexProvider client={convex}>{children}</ConvexProvider>;
}
