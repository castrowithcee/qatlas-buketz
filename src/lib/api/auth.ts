import { getSessionFor } from "@/lib/auth/access";
import { accountActor, type Actor } from "@/lib/auth/actor";
import type { TokenLimits } from "@/lib/rate-limit/values";
import { authenticateApiToken, hasBearerCredential } from "@/lib/tokens";
import type { TokenRightsHeld } from "@/lib/tokens/levels";

export type ApiAuth =
  | {
      via: "token";
      actor: Actor;
      readOnly: boolean;
      rights: TokenRightsHeld;
      limits: TokenLimits;
    }
  | { via: "session"; actor: Actor };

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
    const token = await authenticateApiToken(raw.trim());
    return token ? { via: "token", ...token } : null;
  }
  const session = await getSessionFor(headers);
  return session
    ? { via: "session", actor: accountActor(session.user.id) }
    : null;
}
