import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { startComparison } from "./comparison";
import {
  countItem,
  nothingCounted,
  reconcile,
  type Reconciled,
  type Reconciliation,
} from "./count";
import {
  listItems,
  whileCurrent,
  type ImportJob,
  type ItemPage,
  type ItemQuery,
} from "./job";
import type { ReconciledOutcome } from "./rules";

/**
 * The end of an execution: reads everything that was to be imported from the tables once more and
 * compares it with the upload. It trusts nothing that the execution has counted.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Tasks o of earlier imports that the upload does not name; t is null for one in the trash. */
const ABSENT_SQL = `task_origin o LEFT JOIN task t ON t.id = o.task_id
  WHERE o.project_id = $1 AND o.source = $2 AND o.kind = 'task'
    AND o.origin_id NOT IN (SELECT x.data->>'id' FROM task_import_item x WHERE x.import_id = $3)`;

/** Compares all tasks and ends the execution with the result. Starts over when it is interrupted. */
export async function finishExecution(job: ImportJob): Promise<void> {
  const { importId } = job;
  const compareNext = await startComparison(job, "executing");
  if (!compareNext) return;
  const total = nothingCounted();
  for (let done = 0; ;) {
    const last = await whileCurrent(job, "executing", async (client, from) => {
      const items = await compareNext(client, from, done);
      if (items.length === 0) return 0;
      const results = items.map((item) => {
        const result = reconcile(item);
        countItem(total, item, result);
        return { number: item.number, comparison: result };
      });
      // The policy leaves out the comments of tasks in the trash.
      const comments = await client.query<{ present: number; deleted: number }>(
        `SELECT count(*) FILTER (WHERE c.deleted_at IS NULL)::integer AS present,
                count(*) FILTER (WHERE c.deleted_at IS NOT NULL)::integer AS deleted
           FROM task_origin o JOIN task_comment c ON c.id = o.comment_id
          WHERE o.project_id = $1 AND o.source = $2 AND o.kind = 'comment'
            AND o.origin_id = ANY ($3::text[])`,
        [
          from.projectId,
          from.source,
          items.flatMap(({ data }) => (data.comments ?? []).map((c) => c.id)),
        ],
      );
      total.comments.buketz += comments.rows[0]!.present;
      total.comments.deleted += comments.rows[0]!.deleted;
      await client.query(
        `UPDATE task_import_item i SET comparison = r.comparison
           FROM jsonb_to_recordset($2::jsonb) AS r (number integer, comparison jsonb)
          WHERE i.import_id = $1 AND i.number = r.number`,
        [importId, JSON.stringify(results)],
      );
      return items.at(-1)!.number;
    });
    if (last === null) return;
    if (last === 0) break;
    done = last;
  }
  await whileCurrent(job, "executing", async (client, from) => {
    const absent = await client.query<Reconciliation["absentTasks"]>(
      `SELECT count(t.id)::integer AS tasks,
              (count(*) - count(t.id))::integer AS trashed FROM ${ABSENT_SQL}`,
      [from.projectId, from.source, importId],
    );
    total.absentTasks = absent.rows[0]!;
    await client.query(
      `UPDATE task_import SET status = 'executed', expires_at = NULL, reconciliation = $2
        WHERE id = $1`,
      [importId, JSON.stringify(total)],
    );
  });
}

export type ReconciledItem = {
  /** From 1, in the order of the upload. */
  number: number;
  id: string;
  title: string;
} & Reconciled;
export type ReconciledField = keyof ReconciledItem;

const compared = (name: keyof Reconciled) => `t.comparison->'${name}'`;
const ITEM_SQL: Record<ReconciledField, string> = {
  number: "t.number",
  id: "t.data->>'id'",
  title: "t.data->>'title'",
  outcome: compared("outcome"),
  taskId: compared("taskId"),
  changes: compared("changes"),
  unmapped: compared("unmapped"),
  missingReferences: compared("missingReferences"),
  missingComments: compared("missingComments"),
};

/** How the tasks of an executed import compared with the source at the end of the execution. */
export const listReconciliation = (
  actor: Actor,
  importId: string,
  input: ItemQuery & {
    outcome?: ReconciledOutcome;
    fields: readonly ReconciledField[];
  },
): Promise<ItemPage<Partial<ReconciledItem>>> =>
  listItems(actor, importId, input, {
    fields: Object.fromEntries(input.fields.map((f) => [f, ITEM_SQL[f]])),
    shown: "i.status = 'executed'",
    filter: { by: "t.comparison->>'outcome'", value: input.outcome ?? null },
  });

/** A task that an earlier import from the same source made. */
export type AbsentTask = {
  /** In the source. */
  id: string;
  taskId: string;
};
export type AbsentTaskPage =
  | {
      status: "ok";
      items: AbsentTask[];
      /** Id of the last task of the page, null on the last page. */
      next: string | null;
      /** Of the import. */
      version: number;
    }
  | { status: "not_found" | "not_shown" };

/** The tasks that are in Buketz, but not in the upload, as they are now. In no order that says anything. */
export async function listAbsentTasks(
  actor: Actor,
  importId: string,
  { limit, after }: { limit: number; after: string | null },
): Promise<AbsentTaskPage> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const found = await client.query<{
      projectId: string;
      source: string;
      status: string;
      version: number;
    }>(
      `SELECT project_id AS "projectId", source, status, version
         FROM task_import WHERE id = $1`,
      [importId],
    );
    const own = found.rows[0];
    if (!own) return { status: "not_found" as const };
    if (own.status !== "executed") return { status: "not_shown" as const };
    // One extra row tells whether another page follows.
    const { rows } = await client.query<AbsentTask>(
      `SELECT o.origin_id AS id, o.task_id AS "taskId" FROM ${ABSENT_SQL}
          AND t.id IS NOT NULL AND ($4::uuid IS NULL OR o.task_id > $4)
        ORDER BY o.task_id LIMIT $5`,
      [own.projectId, own.source, importId, after, limit + 1],
    );
    const items = rows.slice(0, limit);
    return {
      status: "ok" as const,
      items,
      next: rows.length > limit ? items.at(-1)!.taskId : null,
      version: own.version,
    };
  });
}
