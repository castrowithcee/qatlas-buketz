import { readAuthEnv } from "@/lib/auth/config";
import { guestBoardPath } from "@/lib/auth/routes";
import { collabGuestPath } from "@/lib/pages/collab-protocol";

/**
 * The cookies that hold the session of a guest: one for the routes of the link and one, with the same
 * value, for the connection to its board. A browser sends them nowhere else in the app, and two links
 * stay apart. The value is a secret: never log it and never put it into an error.
 */

const NAME = "qatlas-one-gast";

/** The session a request names, null without one. Whether it opens anything is up to guest.ts. */
export function readGuestSession(headers: Headers): string | null {
  for (const part of (headers.get("cookie") ?? "").split(";")) {
    const [name, value] = part.trim().split("=");
    if (name === NAME && value) return value;
  }
  return null;
}

/** All of a request's cookies that a route for guests gets to know, null for none. */
export function guestCookieOnly(headers: Headers): string | null {
  const session = readGuestSession(headers);
  return session && `${NAME}=${session}`;
}

/** `linkId` as it stands in the address of the page, because the path of a cookie knows its case. */
export function guestCookies(
  linkId: string,
  guest: { linkId: string; boardId: string },
  /** Null takes the cookies away. */
  session: { value: string; expiresAt: string } | null,
): string[] {
  const seconds = session
    ? Math.max(0, (Date.parse(session.expiresAt) - Date.now()) / 1_000)
    : 0;
  const isSecure = readAuthEnv().publicUrl.protocol === "https:";
  return [
    guestBoardPath(linkId),
    collabGuestPath(guest.boardId, guest.linkId),
  ].map(
    (path) =>
      `${NAME}=${session?.value ?? ""}; Path=${path}; Max-Age=${Math.floor(seconds)}; HttpOnly; SameSite=Strict${isSecure ? "; Secure" : ""}`,
  );
}
