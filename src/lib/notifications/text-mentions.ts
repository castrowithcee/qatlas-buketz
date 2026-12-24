import type { PoolClient } from "pg";
import { query } from "@/lib/db";
import { countMentions } from "@/lib/pages/collab";

/**
 * Mentions on pages and in the descriptions of tasks and of the entries of bases. The database notices every change of such a text
 * and leaves a job, which runs once nobody has written for a minute (app.await_mentions).
 */

/** The job. Its payload names the task, page or entry. */
export const MENTIONS_JOB = "notifications.mentions";

/**
 * Runs what brings back an older text: whom that mentions was told already. Part of the transaction of
 * the change, others may follow in it.
 */
export async function withoutMentions<T>(
  client: Pick<PoolClient, "query">,
  change: () => Promise<T>,
): Promise<T> {
  const set = (value: "off" | "on") =>
    client.query("SELECT set_config('buketz.mentions', $1, true)", [value]);
  await set("off");
  const result = await change();
  await set("on");
  return result;
}

type Uncounted = {
  revision: number;
  counts: Record<string, number> | null;
  silent: number[];
  latest: number;
  stateRevision: number | null;
  state: Uint8Array;
  description: string | null;
  updates: Uint8Array[];
  actors: string[];
};

/**
 * Tells everybody whom the text mentions more often than when it was last counted, for the worker. May
 * be repeated: a text that is counted has nothing left to tell. Throws a ConversionError when there
 * is no time to read it.
 */
export async function tellTextMentions(payload: unknown): Promise<void> {
  if ("baseEntryId" in (payload as object)) {
    return tellEntryMentions(payload as { baseEntryId: string });
  }
  const { taskId, pageId } = payload as Record<
    "taskId" | "pageId",
    string | null
  >;
  const { rows } = await query<Uncounted>(
    `SELECT revision, counts, silent, latest, state_revision AS "stateRevision", state, description,
            updates, actors
       FROM app.uncounted_mentions($1, $2)`,
    [taskId, pageId],
  );
  const row = rows[0];
  if (!row) return;
  const { revision, counts, silent, latest, updates, actors } = row;
  const result = await countMentions({
    revision,
    counts,
    silent,
    start:
      row.stateRevision === null
        ? { text: row.description ?? "" }
        : { revision: row.stateRevision, state: row.state },
    updates,
    actors,
  });
  if (!result.ok) throw new Error("The stored text cannot be read");
  await query(
    "SELECT app.tell_mentions($1, $2, $3, $4, $5::jsonb, $6::jsonb)",
    [
      taskId,
      pageId,
      revision,
      latest,
      JSON.stringify(result.counts),
      JSON.stringify(result.mentions),
    ],
  );
}

/** The description of an entry has no log. Who added which mention the database has noted. */
async function tellEntryMentions({
  baseEntryId,
}: {
  baseEntryId: string;
}): Promise<void> {
  const { rows } = await query<{ revision: number; description: string }>(
    "SELECT revision, description FROM app.uncounted_entry_mentions($1)",
    [baseEntryId],
  );
  const row = rows[0];
  if (!row) return;
  // As a new text, of which every mention is told.
  const result = await countMentions({
    revision: -1,
    counts: {},
    silent: [],
    start: { text: row.description },
    updates: [],
    actors: [],
  });
  if (!result.ok) throw new Error("The stored text cannot be read");
  await query("SELECT app.tell_entry_mentions($1, $2, $3::uuid[])", [
    baseEntryId,
    row.revision,
    result.mentions.map(({ account }) => account),
  ]);
}
