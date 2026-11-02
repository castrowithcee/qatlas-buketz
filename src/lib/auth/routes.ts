/** Paths the access rules refer to. Everything not listed as public needs a session. */

export const SIGN_IN_PATH = "/anmelden";
export const FORGOT_PASSWORD_PATH = "/passwort-vergessen";
export const NEW_PASSWORD_PATH = "/passwort-neu";
export const TOTP_SETUP_PATH = "/konto/zwei-faktor";
export const ADMIN_PATH = "/admin";
/** Reserved for accepting invitations (/einladung/<token>). */
export const INVITATION_PREFIX = "/einladung/";

const PUBLIC_PAGES = new Set([
  SIGN_IN_PATH,
  FORGOT_PASSWORD_PATH,
  NEW_PASSWORD_PATH,
]);

export type PathKind = "public" | "page" | "api";

/**
 * Deny by default: a new route is protected unless it is added here. Static build assets
 * are excluded earlier by the proxy matcher.
 */
export function classifyPath(pathname: string): PathKind {
  if (PUBLIC_PAGES.has(pathname)) return "public";
  if (pathname.startsWith(INVITATION_PREFIX)) return "public";
  if (pathname === "/api/health") return "public";
  if (pathname === "/api/auth" || pathname.startsWith("/api/auth/")) {
    return "public";
  }
  if (pathname === "/api" || pathname.startsWith("/api/")) return "api";
  return "page";
}
