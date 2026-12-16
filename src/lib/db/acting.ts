import type { Actor } from "@/lib/auth/actor";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Transaction settings that the row level security policies and their helpers read. */
export const ACTING_ACCOUNT_SETTING = "buketz.acting_account";
export const ACTING_TOKEN_SETTING = "buketz.acting_token";

/**
 * The statements that bind a transaction to the actor, in order, before anything else runs in it.
 * For a read-only token the last one makes the whole transaction read only. PostgreSQL refuses to
 * take that back once a query has run.
 */
export function actingStatements(
  actor: Actor,
): { text: string; values: unknown[] }[] {
  if (!UUID.test(actor.accountId)) throw new Error("Invalid acting account id");
  const account = {
    text: "SELECT set_config($1, $2, true)",
    values: [ACTING_ACCOUNT_SETTING, actor.accountId],
  };
  if (actor.tokenId === undefined) return [account];
  if (!UUID.test(actor.tokenId)) throw new Error("Invalid acting token id");
  return [
    account,
    {
      text: "SELECT set_config($1, $2, true)",
      values: [ACTING_TOKEN_SETTING, actor.tokenId],
    },
    {
      text: "SELECT set_config('transaction_read_only', 'on', true) WHERE app.acting_token_is_read_only()",
      values: [],
    },
  ];
}
