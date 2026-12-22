import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { enqueue } from "@/lib/jobs";
import { selectTasks } from "@/lib/tasks";
import { loadTargets, selectMapping } from "./assign";
import {
  addLinks,
  differences,
  mapTask,
  mappingContext,
  type CurrentTask,
  type Difference,
  type UnmappedValue,
} from "./compare";
import type { ImportedTask } from "./format";
import {
  lockImport,
  selectImportState,
  type ImportState,
  type ImportSummary,
} from "./index";
import {
  checkLinks,
  outsideReferences,
  type ExistingLink,
  type KnownTask,
  type LinkError,
} from "./links";
import { resolveMapping } from "./mapping";
import type { PreviewOutcome } from "./rules";

/**
 * The preview of an import: what it would create and change, and what it cannot. The worker makes
 * it for the actor of the import, in parts that each have a transaction of their own. It writes to
 * the import and to nothing else.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Tasks per transaction. Each can carry two descriptions of 100,000 characters. */
const PART = 200;

// version is that of the import while this preview is made. Whatever ends the preview raises it.
type PreviewJob = { actor: Actor; importId: string; version: number };

export type RequestPreviewResult =
  | { status: "requested"; import: ImportState }
  | { status: "not_found" }
  | VersionConflict;

/** Lets the worker make the preview, also again for one that got stuck. */
export async function requestPreview(
  actor: Actor,
  importId: string,
  version: number,
): Promise<RequestPreviewResult> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const refused = await lockImport(client, importId, version);
    if (refused) return refused;
    await client.query(
      `UPDATE task_import SET status = 'previewing', summary = NULL, error_code = NULL WHERE id = $1`,
      [importId],
    );
    const state = await selectImportState(client, importId);
    const job: PreviewJob = {
      actor: { accountId: actor.accountId, tokenId: actor.tokenId },
      importId: state.id,
      version: state.version,
    };
    await enqueue("imports.preview", job, { client, maxAttempts: 3 });
    return { status: "requested" as const, import: state };
  });
}

/**
 * Runs fn in a transaction while the import waits for this very preview, and keeps it that way
 * until the end. Null when it does not: the mapping changed, the import was discarded, or the actor
 * lost the token or the permission.
 */
function whileCurrent<T>(
  { actor, importId, version }: PreviewJob,
  fn: (client: PoolClient, from: Origin) => Promise<T>,
): Promise<T | null> {
  return withActingAccount(actor, async (client) => {
    const select = `SELECT project_id AS "projectId", source FROM task_import
        WHERE id = $1 AND version = $2 AND status = 'previewing'`;
    // Without the lock first: a revoked token makes the transaction read only, which refuses to
    // lock even nothing.
    const seen = await client.query(select, [importId, version]);
    if (!seen.rows[0]) return null;
    const { rows } = await client.query<Origin>(`${select} FOR NO KEY UPDATE`, [
      importId,
      version,
    ]);
    return rows[0] ? fn(client, rows[0]) : null;
  });
}
type Origin = { projectId: string; source: string };

/** The tasks that earlier imports made of these ids of the source. */
async function selectKnownTasks(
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

async function selectLinks(
  client: PoolClient,
  taskIds: string[],
  dependencies: boolean,
): Promise<ExistingLink[]> {
  const { rows } = await client.query<ExistingLink>(
    "SELECT task, next, hidden FROM app.task_links_from($1::uuid[], $2)",
    [taskIds, dependencies],
  );
  return rows;
}

const CURRENT_FIELDS = [
  "id",
  "title",
  "description",
  "status",
  "type",
  "priority",
  "milestone",
  "labels",
  "assignee",
  "planned",
  "deadline",
  "customFields",
  "parent",
  "hiddenParent",
  "blockedBy",
] as const satisfies readonly (keyof CurrentTask)[];

/** What the preview says about one task. */
type Result = {
  taskId: string | null;
  changes: Difference[];
  unmapped: UnmappedValue[];
  errors: LinkError[];
  comments: { id: string; outcome: "new" | "imported" }[];
};
export type PreviewItem = {
  /** From 1, in the order of the upload. */
  number: number;
  id: string;
  title: string;
  outcome: PreviewOutcome;
} & Result;
export type PreviewField = keyof PreviewItem;

const NOTHING: ImportSummary = {
  new: 0,
  same: 0,
  different: 0,
  trashed: 0,
  invalid: 0,
  newComments: 0,
  importedComments: 0,
  unmapped: 0,
  errors: 0,
};

async function makePreview(job: PreviewJob): Promise<void> {
  const { actor, importId } = job;
  const start = await whileCurrent(job, async (client, from) => {
    const stored = (await selectMapping(client, importId))!;
    const known = await selectKnownTasks(client, from, [
      ...stored.tasks.map(({ id }) => id),
      ...outsideReferences(stored.tasks),
    ]);
    const taskIds = [...known.values()].map(({ taskId }) => taskId);
    return {
      stored,
      known,
      links: checkLinks(stored.tasks, known, {
        parent: await selectLinks(client, taskIds, false),
        blockedBy: await selectLinks(client, taskIds, true),
      }),
    };
  });
  const targets = start && (await loadTargets(actor, start.stored));
  if (!targets) return;
  const { stored, known, links } = start;
  const context = mappingContext(
    resolveMapping(stored.tasks, stored.decisions, targets),
    targets,
  );
  const origins = new Map(
    [...known].map(([originId, { taskId }]) => [taskId, originId]),
  );
  const originOf = (taskId: string) => origins.get(taskId) ?? null;

  const summary = { ...NOTHING };
  for (let done = 0; done < stored.tasks.length; done += PART) {
    const written = await whileCurrent(job, async (client, from) => {
      const { rows } = await client.query<{
        number: number;
        data: ImportedTask;
      }>(
        `SELECT number, data FROM task_import_item
          WHERE import_id = $1 AND number > $2 AND number <= $3 ORDER BY number`,
        [importId, done, done + PART],
      );
      const current = new Map(
        (
          (await selectTasks(
            client,
            rows.flatMap(({ data }) => known.get(data.id)?.taskId ?? []),
            CURRENT_FIELDS,
          )) as CurrentTask[]
        ).map((task) => [task.id, task]),
      );
      const comments = await client.query<{ id: string }>(
        `SELECT origin_id AS id FROM task_origin
          WHERE project_id = $1 AND source = $2 AND kind = 'comment'
            AND origin_id = ANY ($3::text[])`,
        [
          from.projectId,
          from.source,
          rows.flatMap(({ data }) => (data.comments ?? []).map(({ id }) => id)),
        ],
      );
      const imported = new Set(comments.rows.map(({ id }) => id));

      const items = rows.map(({ number, data }) => {
        const taskId = known.get(data.id)?.taskId ?? null;
        const task = (taskId && current.get(taskId)) || null;
        const mapped = mapTask(data, context);
        const result: Result = {
          taskId,
          changes: [],
          unmapped: mapped.unmapped,
          errors: [],
          comments: (data.comments ?? []).map(({ id }) => ({
            id,
            outcome: imported.has(id) ? "imported" : "new",
          })),
        };
        let outcome: PreviewOutcome = "trashed";
        const checked = links.get(data.id);
        // Without a task it came into the trash since the start.
        if (checked && (task || !taskId)) {
          addLinks(mapped, checked);
          result.errors = checked.errors;
          result.changes = differences(mapped.values, task, originOf);
          if (checked.errors.length > 0) outcome = "invalid";
          else if (!task) outcome = "new";
          else outcome = result.changes.length > 0 ? "different" : "same";
        }
        summary[outcome] += 1;
        summary.unmapped += result.unmapped.length;
        summary.errors += result.errors.length;
        for (const comment of result.comments) {
          summary[
            comment.outcome === "new" ? "newComments" : "importedComments"
          ] += 1;
        }
        return { number, outcome, result };
      });
      await client.query(
        `UPDATE task_import_item i SET outcome = r.outcome, result = r.result
           FROM jsonb_to_recordset($2::jsonb) AS r (number integer, outcome text, result jsonb)
          WHERE i.import_id = $1 AND i.number = r.number`,
        [importId, JSON.stringify(items)],
      );
      return true;
    });
    if (!written) return;
  }
  await finish(job, "previewed", { summary });
}

async function finish(
  job: PreviewJob,
  status: "previewed" | "failed",
  more: { summary?: ImportSummary; errorCode?: string },
): Promise<void> {
  await whileCurrent(job, (client) =>
    client.query(
      "UPDATE task_import SET status = $2, summary = $3, error_code = $4 WHERE id = $1",
      [
        job.importId,
        status,
        more.summary ? JSON.stringify(more.summary) : null,
        more.errorCode ?? null,
      ],
    ),
  );
}

/** The job of the worker. */
export async function runPreview(
  payload: unknown,
  lastAttempt: boolean,
): Promise<void> {
  const job = payload as PreviewJob;
  try {
    await makePreview(job);
  } catch (error) {
    if (lastAttempt) await finish(job, "failed", { errorCode: "internal" });
    throw error;
  }
}

const ITEM_SQL: Record<PreviewField, string> = {
  number: "t.number",
  id: "t.data->>'id'",
  title: "t.data->>'title'",
  outcome: "t.outcome",
  taskId: "t.result->'taskId'",
  changes: "t.result->'changes'",
  unmapped: "t.result->'unmapped'",
  errors: "t.result->'errors'",
  comments: "t.result->'comments'",
};

export type ListPreviewResult =
  | {
      status: "ok";
      items: Partial<PreviewItem>[];
      /** Number of the last task of the page, null on the last page. */
      next: number | null;
      /** Of the import. */
      version: number;
    }
  | { status: "not_found" | "not_previewed" };

/** The tasks of a complete preview in the order of the upload. */
export async function listPreview(
  actor: Actor,
  importId: string,
  input: {
    outcome?: PreviewOutcome;
    limit: number;
    after: number | null;
    fields: readonly PreviewField[];
  },
): Promise<ListPreviewResult> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const fields = input.fields
      .map((field) => `${ITEM_SQL[field]} AS "${field}"`)
      .join(", ");
    // One statement, so that the tasks belong to the preview whose version is told. One extra row
    // tells whether another page follows.
    const { rows } = await client.query<{
      previewed: boolean;
      version: number;
      numbers: number[] | null;
      items: Partial<PreviewItem>[] | null;
    }>(
      `SELECT i.status = 'previewed' AS previewed, i.version, p.numbers, p.items
         FROM task_import i CROSS JOIN LATERAL (
           SELECT array_agg(x.number ORDER BY x.number) AS numbers,
                  json_agg(x.json ORDER BY x.number) AS items
             FROM (SELECT t.number, (SELECT row_to_json(f) FROM (SELECT ${fields}) f) AS json
                     FROM task_import_item t
                    WHERE t.import_id = i.id AND i.status = 'previewed'
                      AND t.number > $2 AND ($3::text IS NULL OR t.outcome = $3)
                    ORDER BY t.number LIMIT $4) x) p
        WHERE i.id = $1`,
      [importId, input.after ?? 0, input.outcome ?? null, input.limit + 1],
    );
    const found = rows[0];
    if (!found) return { status: "not_found" as const };
    if (!found.previewed) return { status: "not_previewed" as const };
    const items = (found.items ?? []).slice(0, input.limit);
    const more = (found.items?.length ?? 0) > input.limit;
    return {
      status: "ok" as const,
      items,
      next: more ? found.numbers![items.length - 1]! : null,
      version: found.version,
    };
  });
}
