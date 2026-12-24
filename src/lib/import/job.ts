import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import type { KnownTask } from "./links";

/** What the jobs of the worker for an import have in common, and the lists of what they made. */

// version is that of the import while the job may run. Whatever ends its work raises it.
export type ImportJob = { actor: Actor; importId: string; version: number };
export type Origin = { workspaceId: string; projectId: string; source: string };

/**
 * Runs fn in a transaction while the import waits for this very job, and keeps it that way until
 * the end. Null when it does not: somebody ended it, the import was discarded, or the actor lost
 * the token or the permission. Domain operations of the actor inside fn join the transaction.
 */
export function whileCurrent<T>(
  { actor, importId, version }: ImportJob,
  status: "previewing" | "executing",
  fn: (client: PoolClient, from: Origin) => Promise<T>,
): Promise<T | null> {
  return withSharedTransaction(actor, async (client) => {
    const select = `SELECT workspace_id AS "workspaceId", project_id AS "projectId", source
         FROM task_import WHERE id = $1 AND version = $2 AND status = $3`;
    const values = [importId, version, status];
    // Without the lock first: a revoked token makes the transaction read only, which refuses to
    // lock even nothing.
    const seen = await client.query(select, values);
    if (!seen.rows[0]) return null;
    const { rows } = await client.query<Origin>(
      `${select} FOR NO KEY UPDATE`,
      values,
    );
    return rows[0] ? fn(client, rows[0]) : null;
  });
}

/** The tasks that imports made of these ids of the source. */
export async function selectKnownTasks(
  client: PoolClient,
  { projectId, source }: Origin,
  originIds: string[],
): Promise<Map<string, KnownTask>> {
  // Only the trash hides a task whose origin the actor sees.
  const { rows } = await client.query<KnownTask & { originId: string }>(
    `SELECT o.origin_id AS "originId", o.task_id AS "taskId",
            NOT EXISTS (SELECT 1 FROM task t WHERE t.id = o.task_id) AS trashed
       FROM task_origin o
      WHERE o.project_id = $1 AND o.source = $2 AND o.kind = 'task'
        AND o.origin_id = ANY ($3::text[])`,
    [projectId, source, originIds],
  );
  return new Map(rows.map(({ originId, ...task }) => [originId, task]));
}

/**
 * Those of the ids whose task the project still shows, but only to others: the actor does not reach it any
 * more. It cannot be imported again, and nothing of it is told.
 */
export async function selectUnreached(
  client: PoolClient,
  { projectId, source }: Origin,
  originIds: string[],
): Promise<Set<string>> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT app.unreached_origins($1, $2, $3::text[]) AS id",
    [projectId, source, originIds],
  );
  return new Set(rows.map(({ id }) => id));
}

/** SQL condition for an import i that was executed, also in part. A preview starts it over. */
export const EXECUTION_SHOWN_SQL =
  "(i.status IN ('executing', 'executed') OR (i.status = 'failed' AND i.summary IS NOT NULL))";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Asks for the tasks of an import t in the order of the upload. */
export type ItemQuery = {
  limit: number;
  /** Number of the last task of the page before. */
  after: number | null;
};
export type ItemPage<T> =
  | {
      status: "ok";
      items: T[];
      /** Number of the last task of the page, null on the last page. */
      next: number | null;
      /** Of the import. */
      version: number;
    }
  | { status: "not_found" | "not_shown" };

/**
 * A page of the tasks t of an import i. fields are SQL expressions by name, shown is the SQL
 * condition for the import to have them, filter compares one expression with a value.
 */
export async function listItems<T>(
  actor: Actor,
  importId: string,
  { limit, after }: ItemQuery,
  from: {
    fields: Record<string, string>;
    shown: string;
    filter: { by: string; value: string | null };
  },
): Promise<ItemPage<T>> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const fields = Object.entries(from.fields)
      .map(([name, value]) => `${value} AS "${name}"`)
      .join(", ");
    // One statement, so that the tasks belong to the state whose version is told. One extra row
    // tells whether another page follows.
    const { rows } = await client.query<{
      shown: boolean;
      version: number;
      numbers: number[] | null;
      items: T[] | null;
    }>(
      `SELECT ${from.shown} AS shown, i.version, p.numbers, p.items
         FROM task_import i CROSS JOIN LATERAL (
           SELECT array_agg(x.number ORDER BY x.number) AS numbers,
                  json_agg(x.json ORDER BY x.number) AS items
             FROM (SELECT t.number, (SELECT row_to_json(f) FROM (SELECT ${fields}) f) AS json
                     FROM task_import_item t
                    WHERE t.import_id = i.id AND ${from.shown}
                      AND t.number > $2 AND ($3::text IS NULL OR ${from.filter.by} = $3)
                    ORDER BY t.number LIMIT $4) x) p
        WHERE i.id = $1`,
      [importId, after ?? 0, from.filter.value, limit + 1],
    );
    const found = rows[0];
    if (!found) return { status: "not_found" as const };
    if (!found.shown) return { status: "not_shown" as const };
    const items = (found.items ?? []).slice(0, limit);
    const more = (found.items?.length ?? 0) > limit;
    return {
      status: "ok" as const,
      items,
      next: more ? found.numbers![items.length - 1]! : null,
      version: found.version,
    };
  });
}
