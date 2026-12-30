import { liveConnection } from "@/lib/assistants/live";
import { getSessionFor } from "@/lib/auth/access";
import { accountActor, type Actor } from "@/lib/auth/actor";
import type { TokenLimits } from "@/lib/rate-limit/values";
import {
  authenticateApiToken,
  bearerCredential,
  hasBearerCredential,
  isApiTokenExpired,
} from "@/lib/tokens";
import type { ChatLevel, TokenRightsHeld } from "@/lib/tokens/levels";
import { errors, type ApiError } from "./errors";
import { actorOf } from "./in-process";

export type ApiAuth =
  | {
      via: "token";
      actor: Actor;
      readOnly: boolean;
      chat: ChatLevel;
      rights: TokenRightsHeld;
      limits: TokenLimits;
    }
  | { via: "session"; actor: Actor };

/**
 * Who calls. A Bearer header decides alone: with one, the cookie is ignored, so a token never
 * acts with more than it is and a bad token is not rescued by a cookie. Without one, the session
 * cookie is validated against the database. Null means not authenticated.
 * A call of the MCP endpoint for an assistant (in-process.ts) is asked of its connection every time,
 * as a token is of the database.
 */
export async function authenticateRequest(
  headers: Headers,
): Promise<ApiAuth | null> {
  const actor = actorOf(headers);
  if (actor) {
    const connection = await liveConnection(actor.tokenId!, actor.accountId);
    if (!connection) return null;
    const { readOnly, chat, rights, limits } = connection;
    return {
      via: "token",
      actor: { ...actor },
      readOnly,
      chat,
      rights,
      limits,
    };
  }
  if (hasBearerCredential(headers)) {
    const token = await authenticateApiToken(bearerCredential(headers));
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
    (await isApiTokenExpired(bearerCredential(headers)))
    ? errors.tokenExpired()
    : errors.unauthenticated();
}
