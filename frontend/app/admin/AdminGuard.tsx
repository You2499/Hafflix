"use client";

import React from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useAuth } from "@/components/auth/AuthProvider";
import { AuthLoadingScreen } from "@/components/auth/AuthLoadingScreen";
import { AdminNotFound } from "@/components/auth/AdminNotFound";

/**
 * Token-bound gate for /admin.
 * Identity AND role resolve live from Convex (`users.me`) against the
 * browser's bearer token — never from stored snapshots, usernames, or ids.
 * Editing browser storage cannot impersonate an admin: a forged token
 * resolves to `me: null` and lands on the designed 404.
 * Allows first-run bootstrap when the user directory is still empty so the
 * initial administrator can be provisioned; afterwards only live admin
 * sessions may enter. Demotions/disables apply immediately in every tab.
 */
export function AdminGuard({ children }: { children: React.ReactNode }) {
  const { session } = useAuth();
  const users = useQuery(api.users.list);
  const me = useQuery(api.users.me, session ? { token: session.token } : "skip");

  // Convex still resolving — hold the logo-only loader, never flash the console.
  if (users === undefined || (session && me === undefined)) {
    return <AuthLoadingScreen />;
  }

  const directoryEmpty = users.length === 0;

  const isAdmin = me !== null && me !== undefined && me.active && me.role === "admin";

  // First-run bootstrap: no accounts exist yet, let the console open so the
  // initial admin can be created from /admin?tab=users.
  if (directoryEmpty) {
    return <>{children}</>;
  }

  if (!isAdmin) {
    return <AdminNotFound reason={session ? "viewer" : "signed-out"} />;
  }

  return <>{children}</>;
}
