"use client";

import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  ReactNode,
} from "react";
import { AnimatePresence, motion } from "framer-motion";
import { usePathname } from "next/navigation";
import Image from "next/image";
import { useQuery, useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { ProfileSelector } from "./ProfileSelector";
import { ProcessingWarningBanner } from "@/components/resilience/ProcessingWarningBanner";

/**
 * Persistent home brand mark. The login portal and the app masthead both
 * carry a top-left logo with identical geometry, but each sits inside an
 * opacity-animated container — so every login, logout, and refresh visibly
 * fades the brand with everything else. A child cannot escape a parent's
 * opacity, so the mark is hoisted here instead: one static layer, mounted
 * always (including pre-hydration), never animated, never unmounted.
 * Pixel-identical metrics to both inner marks make the swap invisible, and
 * pointer-events-none keeps the masthead's home link clickable underneath.
 * Absolute (not fixed) so it scrolls away with the page exactly like the
 * masthead header does. Home route only — /watch and /admin keep their own
 * headers untouched.
 */
function PersistentBrand() {
  const pathname = usePathname();
  const { session } = useAuth();
  // Desktop portal owns its brand (left showcase): the top mark stays off
  // while the portal is up. Visibility is attribute-driven (see
  // .persistent-brand rules) so the decision is correct on first paint —
  // a JS viewport gate would flash the mark on every desktop auth refresh
  // because SSR cannot know the viewport. Mobile always shows the mark.
  if (pathname !== "/") return null;
  return (
    <div
      aria-hidden="true"
      data-active={session ? "true" : "false"}
      className="persistent-brand pointer-events-none absolute left-0 top-0 z-[60] select-none"
    >
      <div className="px-5 pt-4 sm:px-8 md:px-10 lg:px-12 xl:px-14">
        <div className="flex h-16 items-center">
          <Image
            src="/hafflix-logo.png"
            unoptimized
            alt=""
            width={640}
            height={181}
            priority
            decoding="async"
            className="h-6 w-auto"
          />
        </div>
      </div>
    </div>
  );
}

/**
 * Browser session snapshot. Deliberately contains NO role: privilege is
 * resolved live from Convex (`users.me`) on every render, so editing this
 * storage entry can neither escalate to admin nor impersonate another
 * profile — a forged token simply resolves to `me: null` (signed out).
 * userId/username are continuity hints only (watch rails, viewer identity).
 */
export interface AuthSession {
  token: string;
  userId: string;
  username: string;
  loginAt: number;
}

export interface AuthContextValue {
  session: AuthSession | null;
  /** Live server-resolved identity (null while resolving or signed out). */
  liveUser: { userId: string; username: string; role: "admin" | "viewer" } | null;
  /** Bearer token for authenticated mutations (null when signed out). */
  token: string | null;
  logout: () => void;
  updateSession: (patch: { username?: string }) => void;
  /** True only when Convex confirms a live admin row for this token. */
  isAdmin: boolean;
}

const AuthContext = createContext<AuthContextValue>({
  session: null,
  liveUser: null,
  token: null,
  logout: () => {},
  updateSession: () => {},
  isAdmin: false,
});

export const useAuth = () => useContext(AuthContext);

const SESSION_KEY = "hafflix:session";

function readStoredSession(): AuthSession | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
    if (!stored) return null;
    const parsed = JSON.parse(stored) as Partial<AuthSession>;
    // Legacy snapshots (role-based, no token) are unverifiable — drop them
    // and force a fresh password login that mints a real token.
    if (!parsed.token || !parsed.userId || !parsed.username) return null;
    const cleanSession: AuthSession = {
      token: parsed.token,
      userId: parsed.userId,
      username: parsed.username,
      loginAt: typeof parsed.loginAt === "number" ? parsed.loginAt : Date.now(),
    };
    try {
      const serial = JSON.stringify(cleanSession);
      localStorage.setItem(SESSION_KEY, serial);
      sessionStorage.setItem(SESSION_KEY, serial);
    } catch {
      // Ignore
    }
    return cleanSession;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  // Synchronously initialize the token snapshot from sessionStorage (with
  // automatic legacy localStorage migration). Role is NEVER read here.
  const [session, setSession] = useState<AuthSession | null>(() => readStoredSession());

  const [hydrated, setHydrated] = useState(false);

  // Live identity + role from Convex — the sole authority for privilege.
  const liveUser = useQuery(api.users.me, session ? { token: session.token } : "skip");
  const logoutMutation = useMutation(api.users.logout);

  // A stored token the server no longer honors (expired, revoked, or forged)
  // is not a session: sign out locally instead of lingering signed-in.
  useEffect(() => {
    if (session && liveUser === null) {
      setSession(null);
      try {
        sessionStorage.removeItem(SESSION_KEY);
        localStorage.removeItem(SESSION_KEY);
      } catch {
        // Ignore
      }
    }
  }, [session, liveUser]);

  useEffect(() => {
    setHydrated(true);
  }, []);

  // Cross-tab session sync (token snapshots only — never roles)
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== SESSION_KEY) return;
      try {
        if (!e.newValue) {
          setSession(null);
          try {
            sessionStorage.removeItem(SESSION_KEY);
          } catch {
            // Ignore
          }
          return;
        }
        const parsed = JSON.parse(e.newValue) as Partial<AuthSession>;
        if (parsed.token && parsed.userId && parsed.username) {
          setSession({
            token: parsed.token,
            userId: parsed.userId,
            username: parsed.username,
            loginAt: typeof parsed.loginAt === "number" ? parsed.loginAt : Date.now(),
          });
          try {
            sessionStorage.setItem(SESSION_KEY, e.newValue);
          } catch {
            // Ignore
          }
        } else {
          setSession(null);
          try {
            sessionStorage.removeItem(SESSION_KEY);
          } catch {
            // Ignore
          }
        }
      } catch {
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

  const handleLogin = useCallback((data: { userId: string; username: string; token: string }) => {
    // Switching profiles (or re-signing in) orphans the previous tab token
    // server-side — destroy it so the sessions table doesn't grow by one
    // row per sign-in. Fire-and-forget: the new session is already minted.
    try {
      const stored =
        localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
      const prevToken = stored
        ? ((JSON.parse(stored) as Partial<AuthSession>).token ?? undefined)
        : undefined;
      if (prevToken && prevToken !== data.token) {
        logoutMutation({ token: prevToken }).catch(() => undefined);
      }
    } catch {
      // Ignore — never block sign-in on cleanup.
    }
    const newSession: AuthSession = {
      token: data.token,
      userId: data.userId,
      username: data.username,
      loginAt: Date.now(),
    };
    setSession(newSession);
    try {
      const serial = JSON.stringify(newSession);
      localStorage.setItem(SESSION_KEY, serial);
      sessionStorage.setItem(SESSION_KEY, serial);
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
  }, [logoutMutation]);

  const logout = useCallback(() => {
    setSession((prev) => {
      if (prev) {
        // Destroy the server token so a copied storage value dies with logout.
        logoutMutation({ token: prev.token }).catch(() => undefined);
      }
      return null;
    });
    try {
      localStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(SESSION_KEY);
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const key = sessionStorage.key(i);
        if (key && key.startsWith("hafflix_ticket_")) {
          sessionStorage.removeItem(key);
        }
      }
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
  }, [logoutMutation]);

  // Netflix-style session eviction: if playback or an API call encounters a 401,
  // immediately log out and return to the profile selector.
  useEffect(() => {
    const handleAuthExpired = () => {
      console.warn("[Auth] Received hafflix-auth-expired event. Evicting session (Netflix-style logout).");
      logout();
    };
    window.addEventListener("hafflix-auth-expired", handleAuthExpired);
    return () => window.removeEventListener("hafflix-auth-expired", handleAuthExpired);
  }, [logout]);

  const updateSession = useCallback((patch: { username?: string }) => {
    setSession((prev) => {
      if (!prev) return null;
      const next: AuthSession = {
        ...prev,
        ...(patch.username ? { username: patch.username } : {}),
      };
      try {
        const serial = JSON.stringify(next);
        localStorage.setItem(SESSION_KEY, serial);
        sessionStorage.setItem(SESSION_KEY, serial);
      } catch {
        // Ignore
      }
      return next;
    });
  }, []);

  // Privilege comes from the live Convex user row alone. While it resolves
  // (or when signed out) the answer is "not admin" — default deny.
  const resolvedUser = useMemo(
    () =>
      liveUser
        ? { userId: liveUser.userId, username: liveUser.username, role: liveUser.role }
        : null,
    [liveUser],
  );
  const isAdmin = resolvedUser?.role === "admin";
  const pathname = usePathname();
  const isAdminRoute = pathname?.startsWith("/admin");

  // Pre-hydration check: keep a clean neutral dark canvas identical across SSR and initial client paint
  // so refresh never throws hydration mismatches or flashes the login portal when returning to an active session.
  // The brand mark mounts here too, so refreshes never blink the logo.
  if (!hydrated) {
    return (
      <>
        <PersistentBrand />
        <div className="fixed inset-0 bg-[#0A0A0A]" />
      </>
    );
  }

  // Hold the neutral canvas until the stored token (if any) resolves against
  // Convex — never paint the app (or the profile gate) on an unverified role.
  if (session && liveUser === undefined && !isAdminRoute) {
    return (
      <>
        <PersistentBrand />
        <div className="fixed inset-0 bg-[#0A0A0A]" />
      </>
    );
  }

  // Admin routes can be accessed directly without viewer profile selection
  if (isAdminRoute) {
    return (
      <AuthContext
        value={{
          session,
          liveUser: resolvedUser,
          token: session?.token ?? null,
          logout,
          updateSession,
          isAdmin,
        }}
      >
        <PersistentBrand />
        {children}
      </AuthContext>
    );
  }

  return (
    <AuthContext
      value={{
        session,
        liveUser: resolvedUser,
        token: session?.token ?? null,
        logout,
        updateSession,
        isAdmin,
      }}
    >
      <PersistentBrand />
      <ProcessingWarningBanner />
      {/* Standard auth crossfade: 500ms ease-out enter, 300ms exit —
          the same dissolve the hero billboard uses, so login, logout and
          refresh all feel like one system. Mounts animate too (no
          initial={false}): refreshes fade in instead of snapping.
          mode="sync" (not "wait"): the outgoing layer dissolves OVER the
          incoming one instead of collapsing to black first — with the
          full-viewport split portal, the wait-gap read as a stall. The
          portal is a fixed opaque z-50 layer, so the overlap is a clean
          crossfade with no z-fighting. */}
      <AnimatePresence mode="sync">
        {!session ? (
          <ProfileSelector key="auth-profiles" onLogin={handleLogin} />
        ) : (
          <motion.div
            key="auth-app"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.3, ease: "easeOut" } }}
            transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </AuthContext>
  );
}
