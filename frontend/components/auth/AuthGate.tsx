"use client";

import { AuthProvider } from "@/components/auth/AuthProvider";
import type { ReactNode } from "react";

/**
 * Client-side auth gate boundary for the root layout.
 * Wraps children with the AuthProvider which shows the profile
 * selector when no user is logged in.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>;
}
