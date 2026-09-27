"use client";

import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode } from "react";
import { usePathname } from "next/navigation";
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

  const handleLogin = useCallback((data: { userId: string; username: string; role: string }) => {
    const newSession: AuthSession = {
      userId: data.userId,
      username: data.username,
      role: data.role as "admin" | "viewer",
      loginAt: Date.now(),
    };
    setSession(newSession);
    localStorage.setItem(SESSION_KEY, JSON.stringify(newSession));
  }, []);

  const logout = useCallback(() => {
    setSession(null);
    localStorage.removeItem(SESSION_KEY);
  }, []);

  const isAdmin = session?.role === "admin";

  const pathname = usePathname();
  const isAdminRoute = pathname?.startsWith("/admin");

  // Don't render anything until hydrated to avoid flash
  if (!hydrated) {
    return <AuthLoadingScreen />;
  }

  // Admin routes can be accessed directly without viewer profile selection
  if (isAdminRoute) {
    return (
      <AuthContext value={{ session, logout, isAdmin }}>
        {children}
      </AuthContext>
    );
  }

  // If no session on main viewer interface, show profile selector
  if (!session) {
    return <ProfileSelector onLogin={handleLogin} />;
  }

  return (
    <AuthContext value={{ session, logout, isAdmin }}>
      {children}
    </AuthContext>
  );
}
