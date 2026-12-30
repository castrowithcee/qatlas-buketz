import { query } from "@/lib/db";
import type { TokenLimits } from "@/lib/rate-limit/values";
import type { ChatLevel, TokenRightsHeld } from "@/lib/tokens/levels";

export type LiveConnection = {
  clientId: string;
  readOnly: boolean;
  chat: ChatLevel;
  rights: TokenRightsHeld;
  limits: TokenLimits;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The connection of this account if it holds at this moment, which then counts as used. Null when it was ended, went
 * unused for too long, or the account is locked. Nothing of it is kept, so an end counts from the next call on.
 */
export async function liveConnection(
  connectionId: string,
  accountId: string,
): Promise<LiveConnection | null> {
  if (!UUID.test(connectionId) || !UUID.test(accountId)) return null;
  const { rows } = await query<LiveConnection>(
    `SELECT client_id AS "clientId", read_only AS "readOnly", app.chat_level_of_token($1) AS chat,
            json_build_object('delete', can_delete, 'export', can_export, 'import', can_import,
                              'automate', false) AS rights,
            json_build_object('requests', request_limit, 'changes', change_limit,
                              'concurrent', concurrency_limit) AS limits
       FROM app.use_assistant_connection($1, $2)`,
    [connectionId, accountId],
  );
  return rows[0] ?? null;
}
