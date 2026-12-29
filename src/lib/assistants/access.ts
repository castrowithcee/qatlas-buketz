import type { Actor } from "@/lib/auth/actor";
import type { TokenLimits } from "@/lib/rate-limit/values";
import type { ChatLevel, TokenRightsHeld } from "@/lib/tokens/levels";
import { assistantApi } from "./api";
import { assistantOf } from "./catalog";
import { liveConnection } from "./live";
import { CONNECTION_CLAIM } from "./provider";

/** Longer than any that is handed out. */
const MAX_LENGTH = 4_096;

/**
 * The actor behind what an assistant presents at MCP_PATH, with the same as authenticateApiToken tells of a token. Null
 * for anything else: not signed here, for another server or run out, and also for a connection that has ended by now, of
 * which the database is asked every time.
 */
export async function authenticateAssistant(presented: string): Promise<{
  actor: Actor;
  readOnly: boolean;
  chat: ChatLevel;
  rights: TokenRightsHeld;
  limits: TokenLimits;
} | null> {
  const server = assistantApi();
  if (!server || presented.length > MAX_LENGTH) return null;
  const { payload } = await server.api.verifyJWT({
    body: { token: presented },
  });
  if (!payload) return null;
  const { sub, aud, exp, azp, cnf } = payload;
  const connectionId = payload[CONNECTION_CLAIM];
  if (
    typeof sub !== "string" ||
    typeof connectionId !== "string" ||
    typeof exp !== "number" ||
    // For this server alone. Better Auth is content with one of several.
    aud !== server.resource ||
    !assistantOf(azp) ||
    // Bound to a key that nobody here asks for.
    cnf !== undefined
  ) {
    return null;
  }
  const connection = await liveConnection(connectionId, sub);
  if (!connection || connection.clientId !== azp) return null;
  const { readOnly, chat, rights, limits } = connection;
  return {
    actor: { accountId: sub, tokenId: connectionId },
    readOnly,
    chat,
    rights,
    limits,
  };
}
