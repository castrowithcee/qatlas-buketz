import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import { ListGone } from "@/lib/export/json";
import type { InspectedKind } from "./rules";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The entry of the log that the rights in the places read, see app.inspected_places. */
const INSPECTION_ACCESS_SETTING = "buketz.inspection_access";

/** The only personal place that the account keeps its rights in, see app.places_with_permission. */
const ONLY_PRIVATE_PLACE_SETTING = "buketz.only_private_place";

export type InspectedObject = { kind: InspectedKind; id: string };

/**
 * Runs fn as the actor in a transaction that also reads the place in the inspected area that the
 * object lies in. This is the only way in: it first writes to the log that the object is opened and
 * commits that, and the database gives the right for ten minutes and only to a read-only transaction
 * that names this entry.
 *
 * Operations for the area run unchanged inside fn, one after the other, and read as somebody who may
 * only view. fn must read nothing but the object: the entry tells of that alone, the right does not
 * stop at it. "not_open" also when the area has no such object or it is in the trash. Never call it
 * inside withSharedTransaction, then the entry is not committed and nothing is found.
 */
export async function withInspection<T>(
  actor: Actor,
  inspectionId: string,
  object: InspectedObject,
  fn: (client: PoolClient) => Promise<T>,
): Promise<
  | {
      status: "open";
      /** For recordInspectionCopy. */ entryId: string;
      value: T;
    }
  | { status: "not_open" }
> {
  if (!UUID.test(inspectionId) || !UUID.test(object.id)) {
    return { status: "not_open" };
  }
  const entryId = await withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ entry: string | null }>(
      "SELECT app.open_inspected_object($1, $2, $3) AS entry",
      [inspectionId, object.kind, object.id],
    );
    return rows[0]!.entry;
  });
  if (!entryId) return { status: "not_open" };
  try {
    const value = await withSharedTransaction(actor, async (client) => {
      await client.query(
        "SELECT set_config($1, $2, true), set_config('transaction_read_only', 'on', true)",
        [INSPECTION_ACCESS_SETTING, entryId],
      );
      return fn(client);
    });
    return { status: "open", entryId, value };
  } catch (error) {
    // The inspection ended while a list was read page by page.
    if (error instanceof ListGone) return { status: "not_open" };
    throw error;
  }
}

/**
 * For what goes to the team: until the end of the transaction everything in other personal places is
 * hidden, also what the actor sees there by its own rights, together with all that depends on it.
 */
export async function hideOtherPrivatePlaces(
  client: Pick<PoolClient, "query">,
  placeId: string,
): Promise<void> {
  await client.query("SELECT set_config($1, $2, true)", [
    ONLY_PRIVATE_PLACE_SETTING,
    placeId,
  ]);
}

/**
 * Notes in the transaction that writes a copy that the object of the entry went into a place of the
 * team. When it is false the copy must not be made: the inspection is over, the entry is older than
 * ten minutes, or the actor may not edit in the place.
 */
export async function recordInspectionCopy(
  client: Pick<PoolClient, "query">,
  entryId: string,
  placeId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ noted: boolean }>(
    "SELECT app.record_inspected_copy($1, $2) AS noted",
    [entryId, placeId],
  );
  return rows[0]!.noted;
}
