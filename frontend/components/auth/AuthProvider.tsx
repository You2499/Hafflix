"use client";

import React, { createContext, useContext, useState, useEffect, useCallback, Fragment, ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { usePathname } from "next/navigation";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { ProfileSelector } from "./ProfileSelector";
import { AuthLoadingScreen } from "./AuthLoadingScreen";

export interface AuthSession {
  userId: string;
  username: string;
  role: "admin" | "viewer";
  loginAt: number;
}

interface AuthContextValue {
  session: AuthSession | null;
  logout: () => void;
  isAdmin: boolean;
}

const AuthContext = createContext<AuthContextValue>({
  session: null,
  logout: () => {},
  isAdmin: false,
});

export const useAuth = () => useContext(AuthContext);

const SESSION_KEY = "hafflix:session";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const clearHeroState = useMutation(api.spotlight.clearState);

  // Hydrate from localStorage on mount
  useEffect(() => {
    try {
      const stored = localStorage.getItem(SESSION_KEY);
      if (stored) {
        const parsed = JSON.parse(stored) as AuthSession;
        if (parsed.userId && parsed.username) {
          setSession(parsed);
        }
      }
    } catch {
      // Invalid session data
    }
    setHydrated(true);
  }, []);

  // Cross-tab session sync: a new tab opened as admin unlocks /admin there,
  // while viewer tabs stay locked. Logout in any tab locks /admin everywhere.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== SESSION_KEY) return;
      try {
        if (!e.newValue) {
          setSession(null);
          return;
        }
        const parsed = JSON.parse(e.newValue) as AuthSession;
        if (parsed.userId && parsed.username) {
          setSession(parsed);
        } else {
          setSession(null);
        }
      } catch {
        setSession(null);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const handleLogin = useCallback((data: { userId: string; username: string; role: string }) => {    const newSession: AuthSession = {
      userId: data.userId,
      username: data.username,
      role: data.role as "admin" | "viewer",
      loginAt: Date.now(),
    };
    setSession(newSession);
    localStorage.setItem(SESSION_KEY, JSON.stringify(newSession));
    // A profile login is a fresh pick: clear the saved billboard so the
    // next settled load re-evaluates from scratch. Plain refreshes never
    // run this — only profile selection. Fire-and-forget: the page
    // converges via its realtime subscription even if this lands late.
    clearHeroState({ userId: data.userId }).catch(() => undefined);
    // Fresh sessions start pinned at top: the auth overlay unmounts while
    // rails + hero are still settling underneath, and the browser would
    // otherwise hold whatever scroll offset it had and visibly snap once
    // layout lands. Instant (never smooth — no animation to watch).
    requestAnimationFrame(() => {
      try {
        window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      } catch {
        window.scrollTo(0, 0);
      }
    });
  }, [clearHeroState]);

  const logout = useCallback(() => {
    setSession(null);
    localStorage.removeItem(SESSION_KEY);
    // Clean slate: strip tab/dialog params so the next login lands on
    // Home, never a deep-linked tab or title from the last session.
    try {
      const url = new URL(window.location.href);
      url.search = "";
      window.history.replaceState(null, "", url.toString());
    } catch {
      // Non-browser or odd URL — next login reads defaults anyway.
    }
  }, []);

  const isAdmin = session?.role === "admin";

  const pathname = usePathname();
  const isAdminRoute = pathname?.startsWith("/admin");

  // Pre-hydration: the house loading screen in its instant (SSR-painting)
  // form — same canvas as the profile selector, so refresh hands off
  // invisibly on both the main page and the profile screen.
  if (!hydrated) {
    return <AuthLoadingScreen instant />;
  }

  // Admin routes can be accessed directly without viewer profile selection
  if (isAdminRoute) {
    return (
      <AuthContext value={{ session, logout, isAdmin }}>
        {children}
      </AuthContext>
    );
  }

  // Auth <-> app handoff: overlapped crossfade, not a sequential wait.
  // The auth screen is fixed-position, so the app mounts (and starts
  // fetching) underneath while auth fades out above it — no dead beat,
  // ~250ms earlier data fetch, zero layout interplay. Reduced-motion
  // policy lives in the root MotionProvider.
  return (
    <AuthContext value={{ session, logout, isAdmin }}>
      <AnimatePresence>
        {!session ? (
          <ProfileSelector key="auth-profiles" onLogin={handleLogin} />
        ) : (
          // Same fade language as tab switches: the app eases in over the
          // departing auth screen instead of cutting.
          <motion.div
            key="auth-app"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.25, ease: [0, 0, 0.2, 1] }}
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </AuthContext>
  );
}
