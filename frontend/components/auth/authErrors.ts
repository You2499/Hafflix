/**
 * Display-safe error copy for auth surfaces.
 *
 * Convex mutation failures arrive wrapped in server framing
 * (`[CONVEX …] [Request ID: …] Server Error … at handler …`), which must
 * never reach the UI. Known cases map to friendly copy; anything else is
 * stripped of framing with a safe fallback.
 */
export function friendlyAuthError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : "";
  if (/disabled/i.test(raw)) {
    return "This account has been disabled. Contact an administrator.";
  }
  if (/incorrect current password/i.test(raw)) {
    return "That current password doesn't match our records. Try again.";
  }
  if (/invalid username or password/i.test(raw)) {
    return "Incorrect password. Please try again.";
  }
  const stripped = raw
    .replace(/\[CONVEX[^\]]*\]\s*/gi, "")
    .replace(/\[Request ID:[^\]]*\]\s*/gi, "")
    .replace(/^server error\s*/i, "")
    .replace(/^uncaught error:\s*/i, "")
    .replace(/\s+at handler\s*\(.*\)\s*$/s, "")
    .trim();
  return stripped || fallback;
}
