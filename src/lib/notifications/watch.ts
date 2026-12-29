import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { WatchedKind, WatchState } from "./rules";

/**
 * What an account wants to be told about. Personal, so nobody else learns of it and the changes of the
 * workspace leave it out. All it takes is to see the object.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether the actor sees an object of this kind. */
export async function seesObject(
  client: Pick<PoolClient, "query">,
  kind: WatchedKind | "chat_channel",
  id: string,
): Promise<boolean> {
  const found = await client.query(
    kind === "base_entry"
      ? "SELECT 1 WHERE app.sees_base_entry($1)"
      : `SELECT 1 FROM ${kind} WHERE id = $1`,
    [id],
  );
  return found.rowCount === 1;
}

/** Runs fn unless the actor does not see an object of this kind. The policies tell, also of a teamspace. */
function withObject<T>(
  actor: Actor,
  kind: WatchedKind,
  id: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T | null> {
  if (!UUID.test(id)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) =>
    (await seesObject(client, kind, id)) ? fn(client) : null,
  );
}

/** Null when the actor does not see the object. */
export function getWatchState(
  actor: Actor,
  kind: WatchedKind,
  id: string,
): Promise<WatchState | null> {
  return withObject(actor, kind, id, async (client) => {
    const { rows } = await client.query<{ state: WatchState }>(
      `SELECT state FROM watch WHERE account_id = $1 AND ${kind}_id = $2`,
      [actor.accountId, id],
    );
    return rows[0]?.state ?? "none";
  });
}

const ONE_PER_OBJECT = "(account_id, COALESCE(task_id, page_id, project_id))";
const ONE_PER_ENTRY =
  "(account_id, base_entry_id) WHERE base_entry_id IS NOT NULL";

/** The new state, null when the actor does not see the object. */
export function setWatchState(
  actor: Actor,
  kind: WatchedKind,
  id: string,
  state: WatchState,
): Promise<WatchState | null> {
  return withObject(actor, kind, id, async (client) => {
    if (state === "none") {
      await client.query(
        `DELETE FROM watch WHERE account_id = $1 AND ${kind}_id = $2`,
        [actor.accountId, id],
      );
    } else {
      await client.query(
        `INSERT INTO watch (account_id, ${kind}_id, state) VALUES ($1, $2, $3)
         ON CONFLICT ${kind === "base_entry" ? ONE_PER_ENTRY : ONE_PER_OBJECT}
         DO UPDATE SET state = excluded.state, since = excluded.since
         WHERE watch.state <> excluded.state`,
        [actor.accountId, id, state],
      );
    }
    return state;
  });
}
