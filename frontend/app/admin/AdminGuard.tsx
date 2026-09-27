"use client";

import React from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useAuth } from "@/components/auth/AuthProvider";
import { AuthLoadingScreen } from "@/components/auth/AuthLoadingScreen";
import { AdminNotFound } from "@/components/auth/AdminNotFound";

/**
 * Browser-sensitive gate for /admin.
 * - Session lives in localStorage, so a new tab opened as admin unlocks
 *   automatically while viewer tabs stay on the designed 404.
 * - Allows first-run bootstrap when the user directory is still empty so the
 *   initial administrator can be provisioned; afterwards only live admin
 *   sessions may enter.
 */
export function AdminGuard({ children }: { children: React.ReactNode }) {
  const { session } = useAuth();
  const users = useQuery(api.users.list);

  // Convex still resolving — hold the logo-only loader, never flash the console.
  if (users === undefined) {
    return <AuthLoadingScreen />;
  }

  const directoryEmpty = users.length === 0;

  // Role is resolved against the live directory, never from the stored
  // snapshot alone, so demotions/disables apply immediately in every tab.
  const liveAdmin = session
    ? users.find((u) => {
        const idMatch = String(u._id) === String(session.userId);
        const nameMatch =
          u.username.toLowerCase() === session.username.toLowerCase();
        return (idMatch || nameMatch) && u.active && u.role === "admin";
      })
    : undefined;

  const isAdmin = Boolean(liveAdmin);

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
