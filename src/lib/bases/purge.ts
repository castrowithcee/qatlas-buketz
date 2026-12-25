import type { PoolClient } from "pg";
import { query, withTransaction } from "@/lib/db";

/** Its own type, because a large table takes minutes and must not hold up other jobs. */
export const BASE_PURGE_JOB = "bases.purge";

/** Entries per transaction. Others wait for its locks, so it has to stay well below a second. */
const BATCH = 500;
/** Apps per transaction, each with all of its versions. */
const APP_BATCH = 10;

type Expired = {
  kind: "table" | "field" | "entries";
  /** Of entries their table. */
  id: string;
};

/**
 * Deletes for good the tables, fields, entries and apps that have been in the trash for as long as their
 * workspace keeps it, also those of a deleted base. For the worker: it acts for no account. It can stop
 * after every batch and goes on where it was.
 */
export async function purgeBaseTrash(stopping: () => boolean): Promise<void> {
  const { rows } = await query<Expired>(
    "SELECT kind, id FROM app.expired_base_trash()",
  );
  let failure: unknown;
  for (const expired of rows) {
    if (stopping()) return;
    try {
      await purge(expired, stopping);
    } catch (error) {
      // One that cannot be deleted must not hold up the others.
      failure ??= error;
    }
  }
  let more = true;
  while (more && !stopping()) {
    const { rows } = await query<{ more: boolean }>(
      "SELECT app.purge_base_apps($1) AS more",
      [APP_BATCH],
    );
    more = rows[0]!.more;
  }
  if (failure) throw failure;
}

async function purge(
  { kind, id }: Expired,
  stopping: () => boolean,
): Promise<void> {
  // Nothing brings it back from here on.
  if (kind !== "entries" && !(await withTransaction((c) => begin(c, kind, id))))
    return;
  if (kind === "field") {
    // What is written meanwhile may move an entry to the front, so until a round finds nothing.
    while (await clearValues(id, stopping)) {
      if (stopping()) return;
    }
    await inBatches("app.purge_base_field_history($2, $1)", stopping, id);
  } else {
    await inBatches("app.purge_base_entries($2, $1)", stopping, id);
  }
  if (kind === "entries" || stopping()) return;
  await withTransaction(async (client) => {
    if (!(await begin(client, kind, id))) return;
    await client.query("SELECT app.end_base_purge($1, $2)", [kind, id]);
  });
}

/** Deletes the history that is older than its workspace keeps it. For the worker, like purgeBaseTrash. */
export async function purgeBaseHistory(stopping: () => boolean): Promise<void> {
  await inBatches("app.purge_base_history($1)", stopping);
  await query("SELECT app.tend_base_undos()");
}

/** call: SQL that deletes so many and tells whether there may be more. */
async function inBatches(
  call: string,
  stopping: () => boolean,
  ...values: string[]
): Promise<void> {
  let more = true;
  while (more && !stopping()) {
    const { rows } = await query<{ more: boolean }>(`SELECT ${call} AS more`, [
      BATCH,
      ...values,
    ]);
    more = rows[0]!.more;
  }
}

async function begin(
  client: PoolClient,
  kind: string,
  id: string,
): Promise<boolean> {
  const { rows } = await client.query<{ begun: boolean }>(
    "SELECT app.begin_base_purge($1, $2) AS begun",
    [kind, id],
  );
  return rows[0]!.begun;
}

/** Goes once through the entries of the table and takes the value of the field. Whether there was any. */
async function clearValues(
  fieldId: string,
  stopping: () => boolean,
): Promise<boolean> {
  let last = { revision: -1, id: "00000000-0000-0000-0000-000000000000" };
  let found = false;
  while (!stopping()) {
    const { rows } = await query<{
      cleared: number;
      revision: number | null;
      id: string | null;
    }>(
      `SELECT cleared, last_revision AS revision, last_id AS id
         FROM app.purge_base_values($1, $2, $3, $4)`,
      [fieldId, last.revision, last.id, BATCH],
    );
    const { cleared, revision, id } = rows[0]!;
    found ||= cleared > 0;
    if (revision === null || id === null) break;
    last = { revision, id };
  }
  return found;
}
