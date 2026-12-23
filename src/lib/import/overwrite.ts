import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { clientHasProjectPermission } from "@/lib/permissions";
import {
  changeTask,
  lockDependencies,
  removeDependency,
  selectTask,
} from "@/lib/tasks";
import { selectMapping } from "./assign";
import { selectLinks } from "./comparison";
import type { Done, Item } from "./execute";
import { EXECUTION_SHOWN_SQL, selectKnownTasks, type Origin } from "./job";
import { parentDepths } from "./links";
import {
  LINK_PROBLEM,
  linksOf,
  nextStep,
  problem,
  refusalProblems,
  taskOf,
} from "./plan";
import type { PreviewOutcome, Problem } from "./rules";

/**
 * Overwriting tasks of an earlier import. Whoever manages the project chooses them when the execution
 * starts, and the choice stays until the next preview. A task gets exactly the differences that the
 * preview showed, and only while nobody else has changed it since then.
 */

/** All that differ, or the ids in the source of those to overwrite. */
export type Overwrite = "different" | string[];

export type InvalidChoice = {
  status: "invalid_choice";
  /** Index in the list. */
  index: number;
  reason: "unknown" | "not_different";
};
type ChoiceRefusal =
  { status: "forbidden" | "already_chosen" | "not_previewed" } | InvalidChoice;

/** Whether the actor may overwrite tasks, asked in every transaction that does it. */
export const mayOverwrite = (client: PoolClient, { projectId }: Origin) =>
  clientHasProjectPermission(client, projectId, "project.manage");

/** Keeps which tasks to overwrite, once the import is locked. Null when that is done. */
export async function chooseTasks(
  client: PoolClient,
  importId: string,
  overwrite: Overwrite,
): Promise<ChoiceRefusal | null> {
  const found = await client.query<
    Origin & { previewed: boolean; started: boolean }
  >(
    `SELECT i.workspace_id AS "workspaceId", i.project_id AS "projectId", i.source,
            i.status = 'previewed' AS previewed,
            i.status <> 'executed' AND ${EXECUTION_SHOWN_SQL} AS started
       FROM task_import i WHERE i.id = $1`,
    [importId],
  );
  const { previewed, started, ...from } = found.rows[0]!;
  if (!(await mayOverwrite(client, from))) return { status: "forbidden" };
  if (started) return { status: "already_chosen" };
  if (!previewed) return { status: "not_previewed" };

  const { rows } = await client.query<{
    number: number;
    id: string;
    outcome: PreviewOutcome;
  }>(
    `SELECT number, data->>'id' AS id, outcome FROM task_import_item
      WHERE import_id = $1 ORDER BY number`,
    [importId],
  );
  const outcomes = new Map(rows.map(({ id, outcome }) => [id, outcome]));
  if (overwrite !== "different") {
    const index = overwrite.findIndex((id) => outcomes.get(id) !== "different");
    if (index !== -1) {
      const reason = outcomes.has(overwrite[index]!)
        ? "not_different"
        : "unknown";
      return { status: "invalid_choice", index, reason };
    }
  }
  const named = overwrite === "different" ? null : new Set(overwrite);
  const chosen = new Set(
    rows.flatMap(({ id, outcome }) =>
      outcome === "different" && (named?.has(id) ?? true) ? id : [],
    ),
  );

  const { tasks } = (await selectMapping(client, importId))!;
  const known = await selectKnownTasks(
    client,
    from,
    tasks.flatMap(({ id, parent }) => (parent ? [id, parent] : id)),
  );
  const depths = parentDepths(
    // What is there already and not chosen keeps its parent.
    tasks.map(({ id, parent }) =>
      chosen.has(id) || outcomes.get(id) === "new" ? { id, parent } : { id },
    ),
    known,
    await selectLinks(
      client,
      [...known.values()].map(({ taskId }) => taskId),
      "parent",
    ),
  );
  await client.query(
    `UPDATE task_import_item i SET overwrite = r.overwrite, depth = r.depth
       FROM jsonb_to_recordset($2::jsonb) AS r (number integer, overwrite boolean, depth integer)
      WHERE i.import_id = $1 AND i.number = r.number`,
    [
      importId,
      JSON.stringify(
        rows.map(({ number, id }) => ({
          number,
          overwrite: chosen.has(id),
          depth: depths.get(id) ?? 0,
        })),
      ),
    ],
  );
  return null;
}

/**
 * Writes the new values and takes away the dependencies that the source does not have. The parent
 * and further dependencies follow once all tasks have come this far, because only then nothing old
 * can close a cycle. A refusal leaves the task as it is.
 */
export async function overwriteTask(
  client: PoolClient,
  actor: Actor,
  from: Origin,
  {
    number,
    changes,
    hasComments,
    version,
    blockedBy,
    descriptionRevision,
  }: Item,
  taskId: string,
): Promise<Done> {
  const keep = (problems: Problem[]): Done => ({
    number,
    step: hasComments ? "comments" : "done",
    executed: "unchanged",
    problems,
  });
  if (!(await mayOverwrite(client, from))) {
    return keep([problem("forbidden", null, [], NEEDS_MANAGER)]);
  }
  // Dependencies do not count for the version. From here on nobody else changes them.
  await lockDependencies(client, from.workspaceId);
  const current = (await selectTask(client, taskId, ["blockedBy"]))?.blockedBy;
  if (
    version === null ||
    current?.length !== blockedBy.length ||
    !current.every(({ id }) => blockedBy.includes(id))
  ) {
    return keep([problem("conflict")]);
  }
  const changed = await changeTask(
    actor,
    taskId,
    { ...taskOf(changes), version },
    {
      // Missing in a preview that is older than the revisions.
      base:
        descriptionRevision === null
          ? undefined
          : { revision: descriptionRevision },
      // Later it would raise events, which an import does not.
      savesNow: true,
    },
  );
  if (changed.status !== "changed") return keep(refusalProblems(changed));

  const links = linksOf(changes);
  const problems: Problem[] = [];
  for (const blocker of links.removed) {
    const { status } = await removeDependency(actor, taskId, blocker.taskId!);
    const code = LINK_PROBLEM[status];
    if (code) {
      problems.push(
        problem(code, "blockedBy", [blocker.originId ?? []].flat()),
      );
    }
  }
  return {
    number,
    step: nextStep(links, hasComments),
    executed: "overwritten",
    version: changed.task.version,
    problems,
  };
}

export const NEEDS_MANAGER =
  "Overwriting needs the permission to manage the project.";
