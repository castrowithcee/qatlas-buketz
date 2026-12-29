import { getSessionFor } from "@/lib/auth/access";
import { accountActor, type Actor } from "@/lib/auth/actor";
import type { TokenLimits } from "@/lib/rate-limit/values";
import {
  authenticateApiToken,
  hasBearerCredential,
  isApiTokenExpired,
} from "@/lib/tokens";
import type { TokenRightsHeld } from "@/lib/tokens/levels";
import { errors, type ApiError } from "./errors";

export type ApiAuth =
  | {
      via: "token";
      actor: Actor;
      readOnly: boolean;
      rights: TokenRightsHeld;
      limits: TokenLimits;
    }
  | { via: "session"; actor: Actor };

/** Only with hasBearerCredential. */
const presentedToken = (headers: Headers) =>
  headers.get("authorization")!.trim().slice("bearer".length).trim();

/**
 * Who calls. A Bearer header decides alone: with one, the cookie is ignored, so a token never
 * acts with more than it is and a bad token is not rescued by a cookie. Without one, the session
 * cookie is validated against the database. Null means not authenticated.
 */
export async function authenticateRequest(
  headers: Headers,
): Promise<ApiAuth | null> {
  if (hasBearerCredential(headers)) {
    const token = await authenticateApiToken(presentedToken(headers));
    return token ? { via: "token", ...token } : null;
  }
  const session = await getSessionFor(headers);
  return session
    ? { via: "session", actor: accountActor(session.user.id) }
    : null;
}

/**
 * The answer to a call that authenticateRequest does not know. Only whoever has the secret of a token learns that it is
 * over, a revoked one looks like one that never was.
 */
export async function authenticationError(headers: Headers): Promise<ApiError> {
  return hasBearerCredential(headers) &&
    (await isApiTokenExpired(presentedToken(headers)))
    ? errors.tokenExpired()
    : errors.unauthenticated();
}
