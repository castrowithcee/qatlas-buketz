import { getSessionFor } from "@/lib/auth/access";
import { accountActor, type Actor } from "@/lib/auth/actor";
import { authenticateApiToken, hasBearerCredential } from "@/lib/tokens";

export type ApiAuth =
  { via: "token"; actor: Actor } | { via: "session"; actor: Actor };

/**
 * Who calls. A Bearer header decides alone: with one, the cookie is ignored, so a token never
 * acts with more than it is and a bad token is not rescued by a cookie. Without one, the session
 * cookie is validated against the database. Null means not authenticated.
 */
export async function authenticateRequest(
  headers: Headers,
): Promise<ApiAuth | null> {
  if (hasBearerCredential(headers)) {
    const raw = headers.get("authorization")!.trim().slice("bearer".length);
    const actor = await authenticateApiToken(raw.trim());
    return actor ? { via: "token", actor } : null;
  }
  const session = await getSessionFor(headers);
  return session
    ? { via: "session", actor: accountActor(session.user.id) }
    : null;
}
