import type { Actor } from "@/lib/auth/actor";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Transaction settings that the row level security policies and their helpers read. */
export const ACTING_ACCOUNT_SETTING = "buketz.acting_account";
export const ACTING_TOKEN_SETTING = "buketz.acting_token";

/**
 * Names the operation that the transaction belongs to and its kind, which others take part in as well, see
 * app.line_of_base_operation.
 */
export const NAME_OPERATION =
  "SELECT set_config('buketz.operation', $1, true), set_config('buketz.operation_kind', $2, true)";

type Statement = { text: string; values: unknown[] };

/**
 * Names the actor, but lets a read-only token write as well. Only for a transaction that does nothing
 * but call a function of the database which may, see src/lib/audit/exports.ts.
 */
export function identityStatements(actor: Actor): Statement[] {
  if (!UUID.test(actor.accountId)) throw new Error("Invalid acting account id");
  const account = [
    {
      text: "SELECT set_config($1, $2, true)",
      values: [ACTING_ACCOUNT_SETTING, actor.accountId],
    },
  ];
  if (actor.operationId !== undefined) {
    if (!UUID.test(actor.operationId)) throw new Error("Invalid operation id");
    account.push({ text: NAME_OPERATION, values: [actor.operationId, "edit"] });
  }
  if (actor.tokenId === undefined) return account;
  if (!UUID.test(actor.tokenId)) throw new Error("Invalid acting token id");
  return [
    ...account,
    {
      text: "SELECT set_config($1, $2, true)",
      values: [ACTING_TOKEN_SETTING, actor.tokenId],
    },
  ];
}

/**
 * The statements that bind a transaction to the actor, in order, before anything else runs in it.
 * For a read-only token the last one makes the whole transaction read only. PostgreSQL refuses to
 * take that back once a query has run. Only a write in the chat goes by the level of the token there.
 */
export function actingStatements(actor: Actor): Statement[] {
  const identity = identityStatements(actor);
  if (actor.tokenId === undefined) return identity;
  return [
    ...identity,
    {
      text: `SELECT set_config('transaction_read_only', 'on', true) WHERE app.acting_token_is_read_only()${
        actor.writesChat ? " AND app.acting_chat_level() <> 'write'" : ""
      }`,
      values: [],
    },
  ];
}
