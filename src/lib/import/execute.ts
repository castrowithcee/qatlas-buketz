import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { enqueue } from "@/lib/jobs";
import {
  addDependency,
  importComments,
  insertTask,
  lockDependencies,
  lockHierarchy,
  selectTask,
  setTaskParent,
  type ImportedComment,
  type TaskChange,
} from "@/lib/tasks";
import { muteWebhooks } from "@/lib/webhooks";
import type { Difference } from "./compare";
import { lockImport, selectImportState, type ImportState } from "./index";
import {
  EXECUTION_SHOWN_SQL,
  listItems,
  selectKnownTasks,
  selectUnreached,
  whileCurrent,
  type ImportJob,
  type ItemPage,
  type ItemQuery,
  type Origin,
} from "./job";
import type { KnownTask, LinkError } from "./links";
import {
  chooseTasks,
  mayOverwrite,
  NEEDS_MANAGER,
  overwriteTask,
  type InvalidChoice,
  type Overwrite,
} from "./overwrite";
import {
  LINK_PROBLEM,
  linksOf,
  nextPart,
  nextStep,
  PART,
  problem,
  refusalProblems,
  taskOf,
  type LinkChanges,
  type Step,
} from "./plan";
import { finishExecution } from "./reconciliation";
import type {
  ExecutionResult,
  PreviewOutcome,
  Problem,
  ProblemCode,
} from "./rules";

/**
 * The execution of a preview. Each job of the worker does one part of it in one transaction and adds
 * the job for the next one. First come all new tasks and new values, then what connects the tasks,
 * then the comments, and last the comparison with the source. Every task remembers its next step, so
 * a part that is interrupted or delivered twice neither repeats nor leaves out anything.
 *
 * A task that is in Qatlas One already keeps everything it has and only gets new comments, unless it was
 * chosen to be overwritten.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Per transaction, like PART.
const LINKS = 100;
const COMMENTS = 200;

export type RequestExecutionResult =
  | { status: "requested"; import: ImportState }
  | {
      status:
        | "not_found"
        | "not_previewed"
        /** Overwriting needs project.manage. */
        | "forbidden"
        /** The execution goes on with what was chosen when it started. */
        | "already_chosen";
    }
  | InvalidChoice
  | VersionConflict;

/**
 * Lets the worker execute the preview, and overwrite the tasks that are chosen. One that got stuck or
 * failed goes on where it stopped, with the first choice.
 */
export async function requestExecution(
  actor: Actor,
  importId: string,
  version: number,
  overwrite?: Overwrite,
): Promise<RequestExecutionResult> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const refused = await lockImport(client, importId, version);
    if (refused) return refused;
    const unchosen =
      overwrite && (await chooseTasks(client, importId, overwrite));
    if (unchosen) return unchosen;
    // The new time limit also raises the version, which ends the jobs of an earlier request. It
    // deletes an execution whose actor lost its rights for good.
    const changed = await client.query(
      `UPDATE task_import i
          SET status = 'executing', error_code = NULL, expires_at = now() + interval '7 days'
        WHERE i.id = $1 AND i.status <> 'executed'
          AND (i.status = 'previewed' OR ${EXECUTION_SHOWN_SQL})`,
      [importId],
    );
    if (!changed.rowCount) return { status: "not_previewed" as const };
    const state = await selectImportState(client, importId);
    await enqueuePart(client, {
      actor: { accountId: actor.accountId, tokenId: actor.tokenId },
      importId: state.id,
      version: state.version,
    });
    return { status: "requested" as const, import: state };
  });
}

const enqueuePart = (client: PoolClient, job: ImportJob) =>
  enqueue("imports.execute", job, { client, maxAttempts: 3 });

/** The job of the worker. */
export async function runExecution(
  payload: unknown,
  lastAttempt: boolean,
): Promise<void> {
  const job = payload as ImportJob;
  try {
    const more = await whileCurrent(job, "executing", async (client, from) => {
      await muteWebhooks(client);
      // Two imports from the same source would otherwise create the same task at the same time.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [`task_import:${from.projectId}:${from.source}`],
      );
      if (!(await executePart(client, job, from))) return false;
      await enqueuePart(client, job);
      return true;
    });
    if (more === false) await finishExecution(job);
  } catch (error) {
    if (lastAttempt) {
      await whileCurrent(job, "executing", (client) =>
        client.query(
          "UPDATE task_import SET status = 'failed', error_code = 'internal' WHERE id = $1",
          [job.importId],
        ),
      );
    }
    throw error;
  }
}

/** What a part did for one task. */
export type Done = {
  number: number;
  step: Step;
  executed?: ExecutionResult;
  /** Of an overwritten task. */
  version?: number;
  problems?: Problem[];
  added?: number;
};

const STEPS = { task: createTasks, links: linkTasks, comments: addComments };

/** Does the next part of the first step that is still open. False when nothing is left. */
async function executePart(
  client: PoolClient,
  job: ImportJob,
  from: Origin,
): Promise<boolean> {
  const { importId } = job;
  const open = await client.query<{
    number: number;
    step: keyof typeof STEPS;
    overwrite: boolean;
  }>(
    `SELECT number, step, overwrite FROM task_import_item
      WHERE import_id = $1 AND step <> 'done'
      ORDER BY array_position(ARRAY['task', 'links', 'comments'], step), depth, number LIMIT $2`,
    [importId, PART],
  );
  const part = nextPart(open.rows);
  if (!part) return false;
  const { rows: items } = await client.query<Item>(
    `SELECT number, data->>'id' AS id, outcome, overwrite, task_version AS version,
            COALESCE(result->'blockedBy', '[]') AS "blockedBy",
            (result->>'descriptionRevision')::integer AS "descriptionRevision",
            COALESCE(result->'changes', '[]') AS changes,
            COALESCE(result->'errors', '[]') AS errors,
            jsonb_array_length(COALESCE(data->'comments', '[]')) > 0 AS "hasComments"
       FROM task_import_item WHERE import_id = $1 AND number = ANY ($2::integer[]) ORDER BY number`,
    [importId, part.numbers],
  );
  const done = await STEPS[part.step](client, job, from, items);
  const saved = await client.query(
    `UPDATE task_import_item i
        SET step = r.step, executed = COALESCE(r.executed, i.executed),
            task_version = COALESCE(r.version, i.task_version),
            problems = i.problems || COALESCE(r.problems, '[]'),
            comments_added = i.comments_added + COALESCE(r.added, 0)
       FROM jsonb_to_recordset($2::jsonb)
         AS r (number integer, step text, executed text, version integer, problems jsonb, added integer)
      WHERE i.import_id = $1 AND i.number = r.number`,
    [importId, JSON.stringify(done)],
  );
  // The policies leave out rows without an error. Whoever just lost the permission must not create
  // a task whose next step is not kept.
  if (saved.rowCount !== done.length) {
    throw new Error("Not every step of the import could be kept");
  }
  return true;
}

export type Item = {
  number: number;
  id: string;
  outcome: PreviewOutcome;
  /** Chosen to be overwritten. */
  overwrite: boolean;
  /** The task has this version unless somebody else changed it. Null for a new one. */
  version: number | null;
  /** Ids of what the task waited for in the preview. */
  blockedBy: string[];
  /** Of the description in the preview. Null for a new task. */
  descriptionRevision: number | null;
  /** For a new task all it is to hold. */
  changes: Difference[];
  errors: LinkError[];
  hasComments: boolean;
};

async function createTasks(
  client: PoolClient,
  { actor }: ImportJob,
  from: Origin,
  items: Item[],
): Promise<Done[]> {
  const known = await selectKnownTasks(
    client,
    from,
    items.map(({ id }) => id),
  );
  const unreached = await selectUnreached(
    client,
    from,
    items.map(({ id }) => id),
  );
  const done: Done[] = [];
  for (const item of items) {
    const { number, id, outcome, changes, errors, hasComments } = item;
    const reject = (problems: Problem[]) =>
      done.push({ number, step: "done", executed: "rejected", problems });
    const existing = known.get(id);
    if (existing?.trashed) {
      done.push({ number, step: "done", executed: "trashed" });
    } else if (existing && item.overwrite) {
      done.push(
        await overwriteTask(client, actor, from, item, existing.taskId),
      );
    } else if (existing) {
      const step = hasComments ? "comments" : "done";
      done.push({ number, step, executed: "unchanged" });
    } else if (unreached.has(id)) {
      reject([problem("forbidden")]);
    } else if (outcome === "invalid") {
      reject(errors.map((e) => problem(e.code, e.field, e.references)));
    } else if (outcome !== "new") {
      // It has left the project or the trash, and the preview only names what differed.
      reject([problem("stale_preview")]);
    } else {
      const created = await insertTask(
        client,
        actor,
        { workspaceId: from.workspaceId, projectIds: [from.projectId] },
        // The source names the title of every task.
        taskOf(changes) as TaskChange & { title: string },
        // The preview tells everything a new task holds.
        { applyDefaults: false },
      );
      if (created.status !== "created") {
        reject(refusalProblems(created));
        continue;
      }
      await client.query(
        `INSERT INTO task_origin (workspace_id, project_id, source, origin_id, task_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [from.workspaceId, from.projectId, from.source, id, created.task.id],
      );
      const step = nextStep(linksOf(changes), hasComments);
      done.push({ number, step, executed: "created" });
    }
  }
  return done;
}

/** Why nothing can be added to a task that the execution created or found before. */
const lostProblem = (task: KnownTask | undefined, field: string | null) =>
  problem(task ? "trashed" : "conflict", field);

async function linkTasks(
  client: PoolClient,
  { actor }: ImportJob,
  from: Origin,
  items: Item[],
): Promise<Done[]> {
  // Before any lock on a task, and several of them get one here.
  await lockHierarchy(client, from.workspaceId);
  await lockDependencies(client, from.workspaceId);
  const allowed =
    items.some(({ overwrite }) => overwrite) &&
    (await mayOverwrite(client, from));
  let count = 0;
  const part = items
    .map((item) => ({ ...item, links: linksOf(item.changes) }))
    .filter(({ links }) => {
      const fits = count < LINKS;
      count += links.added.length;
      return fits;
    });
  const known = await selectKnownTasks(
    client,
    from,
    part.flatMap(({ id, links }) => [
      id,
      ...(links.parent ? [links.parent] : []),
      ...links.added,
    ]),
  );
  const done: Done[] = [];
  for (const { number, id, links, hasComments, overwrite, version } of part) {
    const task = known.get(id);
    const write = (taskId: string) =>
      !overwrite
        ? linkTask(client, actor, { taskId, version: null }, links, known)
        : allowed
          ? linkTask(client, actor, { taskId, version }, links, known)
          : forbiddenLinks(links);
    done.push(
      task && !task.trashed
        ? {
            number,
            step: hasComments ? "comments" : "done",
            problems: await write(task.taskId),
          }
        : { number, step: "done", problems: [lostProblem(task, null)] },
    );
  }
  return done;
}

/** The task was overwritten, and then its actor stopped being a manager of the project. */
const forbiddenLinks = ({ parent, added }: LinkChanges): Problem[] => [
  ...(parent === undefined
    ? []
    : [problem("forbidden", "parent", parent ? [parent] : [], NEEDS_MANAGER)]),
  ...(added.length === 0
    ? []
    : [problem("forbidden", "blockedBy", added, NEEDS_MANAGER)]),
];

/** version is that of an overwritten task, null for a new one. */
async function linkTask(
  client: PoolClient,
  actor: Actor,
  { taskId, version }: { taskId: string; version: number | null },
  { parent, added }: LinkChanges,
  known: ReadonlyMap<string, KnownTask>,
): Promise<Problem[]> {
  const problems: Problem[] = [];
  const link = async (
    field: "parent" | "blockedBy",
    originId: string,
    write: (other: string) => Promise<ProblemCode | null>,
  ) => {
    const other = known.get(originId);
    const code = !other
      ? "missing_reference"
      : other.trashed
        ? "trashed"
        : await write(other.taskId);
    if (code) problems.push(problem(code, field, [originId]));
  };
  const setParent = async (other: string | null) => {
    // For a new task the preview names no parent rather than null.
    if (version === null) {
      return other === null ? null : setNewParent(client, actor, taskId, other);
    }
    const { status } = await setTaskParent(actor, taskId, other, version);
    return LINK_PROBLEM[status];
  };
  if (parent === null) {
    const code = await setParent(null);
    if (code) problems.push(problem(code, "parent"));
  } else if (parent !== undefined) {
    await link("parent", parent, setParent);
  }
  for (const originId of added) {
    await link("blockedBy", originId, async (other) => {
      const { status } = await addDependency(actor, taskId, other);
      return LINK_PROBLEM[status];
    });
  }
  return problems;
}

/** Leaves a parent that somebody has given to the new task in the meantime. */
async function setNewParent(
  client: PoolClient,
  actor: Actor,
  taskId: string,
  parentId: string,
): Promise<ProblemCode | null> {
  for (;;) {
    const task = await selectTask(client, taskId, [
      "version",
      "parent",
      "hiddenParent",
    ]);
    if (!task) return "trashed";
    if (task.parent?.id === parentId) return null;
    if (task.parent || task.hiddenParent) return "conflict";
    const { status } = await setTaskParent(
      actor,
      taskId,
      parentId,
      task.version!,
    );
    // Something else about the task changed since it was read.
    if (status !== "version_conflict") return LINK_PROBLEM[status];
  }
}

async function addComments(
  client: PoolClient,
  { importId, actor }: ImportJob,
  from: Origin,
  items: Item[],
): Promise<Done[]> {
  const { rows } = await client.query<{
    number: number;
    comment: ImportedComment & { id: string };
  }>(
    `SELECT i.number, c.value AS comment
       FROM task_import_item i
      CROSS JOIN LATERAL jsonb_array_elements(i.data->'comments') WITH ORDINALITY AS c (value, position)
      WHERE i.import_id = $1 AND i.number = ANY ($2::integer[])
        AND NOT EXISTS (
          SELECT 1 FROM task_origin o
           WHERE o.project_id = $3 AND o.source = $4 AND o.kind = 'comment'
             AND o.origin_id = c.value->>'id')
      ORDER BY i.number, c.position LIMIT $5`,
    [
      importId,
      items.map(({ number }) => number),
      from.projectId,
      from.source,
      COMMENTS + 1,
    ],
  );
  // The first comment beyond the part: its task, and those behind it, are not complete yet.
  const rest = rows[COMMENTS]?.number ?? Infinity;
  const part = rows.slice(0, COMMENTS);
  const known = await selectKnownTasks(
    client,
    from,
    items.map(({ id }) => id),
  );
  const done: Done[] = [];
  for (const { number, id } of items) {
    if (number > rest) break;
    const comments = part.filter((row) => row.number === number);
    const step = number === rest ? "comments" : "done";
    if (comments.length === 0) {
      done.push({ number, step });
      continue;
    }
    const task = known.get(id);
    if (!task || task.trashed) {
      const problems = [lostProblem(task, "comments")];
      done.push({ number, step: "done", problems });
      continue;
    }
    const added = await importComments(
      client,
      actor,
      task.taskId,
      comments.map(({ comment: { author, createdAt, body } }) => ({
        author,
        createdAt,
        body,
      })),
    );
    if (added.status !== "created") {
      const code = added.status === "forbidden" ? "forbidden" : "trashed";
      const problems = [problem(code, "comments")];
      done.push({ number, step: "done", problems });
      continue;
    }
    await client.query(
      `INSERT INTO task_origin (workspace_id, project_id, source, origin_id, task_id, comment_id)
       SELECT $1::uuid, $2::uuid, $3::text, c.origin, $4::uuid, c.id FROM unnest($5::text[], $6::uuid[]) AS c (origin, id)`,
      [
        from.workspaceId,
        from.projectId,
        from.source,
        task.taskId,
        comments.map(({ comment }) => comment.id),
        added.ids,
      ],
    );
    done.push({ number, step, added: added.ids.length });
  }
  return done;
}

export type ExecutionItem = {
  /** From 1, in the order of the upload. */
  number: number;
  id: string;
  title: string;
  /** Null while it is still to come. */
  result: ExecutionResult | null;
  taskId: string | null;
  newComments: number;
  problems: Problem[];
};
export type ExecutionField = keyof ExecutionItem;

const ITEM_SQL: Record<ExecutionField, string> = {
  number: "t.number",
  id: "t.data->>'id'",
  title: "t.data->>'title'",
  result: "t.executed",
  taskId: `(SELECT o.task_id FROM task_origin o
             WHERE o.project_id = i.project_id AND o.source = i.source AND o.kind = 'task'
               AND o.origin_id = t.data->>'id')`,
  newComments: "t.comments_added",
  problems: "t.problems",
};

/** What became of the tasks, in the order of the upload, also while the import is being executed. */
export const listExecution = (
  actor: Actor,
  importId: string,
  input: ItemQuery & {
    result?: ExecutionResult;
    /** Only tasks that were not taken over, in whole or in part. */
    leftOut?: boolean;
    fields: readonly ExecutionField[];
  },
): Promise<ItemPage<Partial<ExecutionItem>>> =>
  listItems(actor, importId, input, {
    fields: Object.fromEntries(input.fields.map((f) => [f, ITEM_SQL[f]])),
    shown: EXECUTION_SHOWN_SQL,
    filters: [
      input.leftOut
        ? {
            by: "(t.executed IN ('rejected', 'trashed') OR t.problems <> '[]')::text",
            value: "true",
          }
        : { by: "t.executed", value: input.result },
    ],
  });
