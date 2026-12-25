import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { NAME_OPERATION } from "@/lib/db/acting";

/**
 * What belongs together in the history of a base, see history.ts. Without a name every transaction is an operation of
 * its own.
 */

/**
 * The actor for requests that a client joins to one operation by a key of its own. The same key means something else
 * for every account and token.
 */
export function withOperationKey(actor: Actor, key: string): Actor {
  const hex = createHash("sha256")
    .update(JSON.stringify([actor.accountId, actor.tokenId ?? null, key]))
    .digest("hex");
  // The form of a UUID of version 8, which is there for ids of one's own making.
  const operationId = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
  return { ...actor, operationId };
}

/** Makes the rest of the transaction a part of an operation that takes several. Before anything is written in a base. */
export async function nameOperation(
  client: Pick<PoolClient, "query">,
  kind: "import" | "undo",
  id: string,
): Promise<void> {
  await client.query(NAME_OPERATION, [id, kind]);
}

/** Like nameOperation for one that takes a line back, or only one operation of it. */
export async function nameUndo(
  client: Pick<PoolClient, "query">,
  id: string,
  undone: { lineId: string; operationId: string | null },
): Promise<void> {
  await nameOperation(client, "undo", id);
  await client.query(
    "SELECT set_config('buketz.undoes', $1, true), set_config('buketz.undoes_operation', $2, true)",
    [undone.lineId, undone.operationId ?? ""],
  );
}

/** Keeps out of the history what the rest of the transaction does to entries. Rules and webhooks still hear of it. */
export async function muteBaseHistory(
  client: Pick<PoolClient, "query">,
): Promise<void> {
  await client.query("SELECT set_config('buketz.entry_history', 'off', true)");
}
