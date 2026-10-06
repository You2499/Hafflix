"use client";

import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { usePathname } from "next/navigation";
import { ProfileSelector } from "./ProfileSelector";

export interface AuthSession {
  userId: string;
  username: string;
  role: "admin" | "viewer";
  loginAt: number;
}

export interface AuthContextValue {
  session: AuthSession | null;
  logout: () => void;
  updateSession: (patch: Partial<AuthSession>) => void;
  isAdmin: boolean;
}

const AuthContext = createContext<AuthContextValue>({
  session: null,
  logout: () => {},
  updateSession: () => {},
  isAdmin: false,
});

export const useAuth = () => useContext(AuthContext);

const SESSION_KEY = "hafflix:session";

export function AuthProvider({ children }: { children: ReactNode }) {
  // Synchronously initialize session from sessionStorage (with automatic legacy localStorage migration)
  const [session, setSession] = useState<AuthSession | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      const stored = sessionStorage.getItem(SESSION_KEY) || localStorage.getItem(SESSION_KEY);
      if (stored) {
        const parsed = JSON.parse(stored) as AuthSession;
        if (parsed.userId && parsed.username) {
          try {
            sessionStorage.setItem(SESSION_KEY, stored);
            localStorage.removeItem(SESSION_KEY);
          } catch {
            // Ignore
          }
          return parsed;
        }
      }
    } catch {
      // Invalid session data
    }
    return null;
  });

  const [hydrated, setHydrated] = useState(false);
  const [isLoggedOut, setIsLoggedOut] = useState(false);

  useEffect(() => {
    setHydrated(true);
  }, []);

  // Cross-tab session sync
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== SESSION_KEY) return;
      try {
        if (!e.newValue) {
          setIsLoggedOut(true);
          setSession(null);
          try {
            sessionStorage.removeItem(SESSION_KEY);
          } catch {
            // Ignore
          }
          return;
        }
        const parsed = JSON.parse(e.newValue) as AuthSession;
        if (parsed.userId && parsed.username) {
          setSession(parsed);
          try {
            sessionStorage.setItem(SESSION_KEY, e.newValue);
          } catch {
            // Ignore
          }
        } else {
          setIsLoggedOut(true);
          setSession(null);
          try {
            sessionStorage.removeItem(SESSION_KEY);
          } catch {
            // Ignore
          }
        }
      } catch {
        setIsLoggedOut(true);
        setSession(null);
        try {
          sessionStorage.removeItem(SESSION_KEY);
        } catch {
          // Ignore
        }
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const handleLogin = useCallback((data: { userId: string; username: string; role: string }) => {
    setIsLoggedOut(false);
    const newSession: AuthSession = {
      userId: data.userId,
      username: data.username,
      role: data.role as "admin" | "viewer",
      loginAt: Date.now(),
    };
    setSession(newSession);
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(newSession));
      localStorage.removeItem(SESSION_KEY);
    } catch {
      // Ignore
    }
    requestAnimationFrame(() => {
      try {
        window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      } catch {
        window.scrollTo(0, 0);
      }
    });
  }, []);

  const logout = useCallback(() => {
    setIsLoggedOut(true);
    setSession(null);
    try {
      sessionStorage.removeItem(SESSION_KEY);
      localStorage.removeItem(SESSION_KEY);
    } catch {
      // Ignore
    }
    try {
      const url = new URL(window.location.href);
      url.search = "";
      window.history.replaceState(null, "", url.toString());
    } catch {
      // Ignore
    }
  }, []);

  const updateSession = useCallback((patch: Partial<AuthSession>) => {
    setSession((prev) => {
      if (!prev) return null;
      const next = { ...prev, ...patch };
      try {
        sessionStorage.setItem(SESSION_KEY, JSON.stringify(next));
      } catch {
        // Ignore
      }
      return next;
    });
  }, []);

  const isAdmin = session?.role === "admin";
  const pathname = usePathname();
  const isAdminRoute = pathname?.startsWith("/admin");

  // Pre-hydration check: if already authenticated, keep a clean neutral dark canvas;
  // otherwise render the Auth portal directly so refresh never flashes any loading screen.
  if (!hydrated) {
    if (session) {
      return <div className="fixed inset-0 bg-[#0A0A0A]" />;
    }
    return (
      <AuthContext value={{ session: null, logout, updateSession, isAdmin: false }}>
        <AnimatePresence initial={false} mode="wait">
          <ProfileSelector key="auth-profiles" onLogin={handleLogin} />
        </AnimatePresence>
      </AuthContext>
    );
  }

  // Admin routes can be accessed directly without viewer profile selection
  if (isAdminRoute) {
    return (
      <AuthContext value={{ session, logout, updateSession, isAdmin }}>
        {children}
      </AuthContext>
    );
  }

  return (
    <AuthContext value={{ session, logout, updateSession, isAdmin }}>
      <AnimatePresence initial={false} mode="wait">
        {!session ? (
          <ProfileSelector key="auth-profiles" onLogin={handleLogin} isLogout={isLoggedOut} />
        ) : (
          <motion.div
            key="auth-app"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </AuthContext>
  );
}
