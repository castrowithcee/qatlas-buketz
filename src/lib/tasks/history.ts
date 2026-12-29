import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { TaskAgent } from "./agent";
import type { Task } from "./index";
import { entryActor, instant, type EntryActor } from "./sql";

/**
 * The history of a task: what changed, from what to what, and who did it. Every operation that
 * changes a task writes it in its transaction, and nobody changes an entry afterwards. Only what
 * people write in a description gets its entry later, see description-version.ts. Reading needs
 * project.history in one of the projects of the task.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type HistoryChange = {
  /** created, deleted, restored, claim, projects, attachments, parent, subtasks, a field of the task, or customFields.<field id>. */
  field: string;
  /** In the form the task carries it, a description only as { length } and an agent stored by its id. Null for nothing. */
  oldValue: unknown;
  newValue: unknown;
};

const PLAIN_FIELDS = [
  "title",
  "status",
  "type",
  "priority",
  "milestone",
  "labels",
  "assignee",
  "planned",
  "deadline",
] as const;

type Tracked = Pick<
  Task,
  (typeof PLAIN_FIELDS)[number] | "description" | "customFields"
> & { agent: Pick<TaskAgent, "id"> | null };

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/** What differs between two states of a task. */
export function historyOf(before: Tracked, after: Tracked): HistoryChange[] {
  const changes: HistoryChange[] = [];
  const add = (field: string, oldValue: unknown, newValue: unknown) => {
    if (!same(oldValue, newValue)) changes.push({ field, oldValue, newValue });
  };
  for (const field of PLAIN_FIELDS) add(field, before[field], after[field]);
  add("agent", before.agent?.id ?? null, after.agent?.id ?? null);
  if (before.description !== after.description) {
    changes.push({
      field: "description",
      oldValue: { length: before.description.length },
      newValue: { length: after.description.length },
    });
  }
  const ids = new Set([
    ...Object.keys(before.customFields),
    ...Object.keys(after.customFields),
  ]);
  for (const id of [...ids].sort()) {
    add(
      `customFields.${id}`,
      before.customFields[id] ?? null,
      after.customFields[id] ?? null,
    );
  }
  return changes;
}

/**
 * An entry to write. With onlyIn it exists only for those who may read the history in that
 * project of the task, others do not even learn that there is one.
 */
type NewEntry = HistoryChange & { onlyIn?: string };

/**
 * Writes entries for the acting account and token. Call it before recordTask: it locks the task
 * against deletion, and nothing may wait for a lock after recordChange.
 */
export async function recordHistory(
  client: Pick<PoolClient, "query">,
  task: { id: string; workspaceId: string },
  changes: NewEntry[],
): Promise<void> {
  await recordHistories(
    client,
    task.workspaceId,
    changes.map((change) => ({ ...change, taskId: task.id })),
  );
}

/** recordHistory for several tasks of a workspace. */
export async function recordHistories(
  client: Pick<PoolClient, "query">,
  workspaceId: string,
  changes: (NewEntry & { taskId: string })[],
): Promise<void> {
  if (changes.length === 0) return;
  await client.query(
    `INSERT INTO task_history (task_id, workspace_id, project_id, field, old_value, new_value)
     SELECT (c.entry ->> 'taskId')::uuid, $1::uuid, (c.entry ->> 'onlyIn')::uuid, c.entry ->> 'field',
            NULLIF(c.entry -> 'oldValue', 'null'), NULLIF(c.entry -> 'newValue', 'null')
       FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS c (entry, number)
      ORDER BY c.number`,
    [workspaceId, JSON.stringify(changes)],
  );
}

export type HistoryEntry = HistoryChange & {
  id: string;
  actor: EntryActor;
  createdAt: string;
  /** Whether the entry names a task or project the actor does not see. Its values are null then. */
  hidden: boolean;
  /**
   * The rule that made the change for the account, null for a change without one. Its ids are null for whoever
   * does not manage its project, and once it is deleted.
   */
  automation: { id: string | null; projectId: string | null } | null;
};

export type ListHistoryResult =
  | { status: "ok"; items: HistoryEntry[]; next: string | null }
  | { status: "not_found" | "forbidden" | "invalid_cursor" };

/** An agent with the name it has now, as nobody else could look it up. */
const shownValue = (value: string) =>
  `CASE WHEN h.field = 'agent' AND ${value} IS NOT NULL
        THEN to_jsonb(app.shown_agent((${value} #>> '{}')::uuid, h.task_id)) ELSE ${value} END`;

/** SQL for the HistoryEntry of a row of HISTORY_FROM. */
export const HISTORY_COLUMNS = `h.id, h.field, ${entryActor("h")} AS actor,
  CASE WHEN NOT v.hidden THEN ${shownValue("h.old_value")} END AS "oldValue",
  CASE WHEN NOT v.hidden THEN ${shownValue("h.new_value")} END AS "newValue",
  v.hidden, ${instant("h.created_at")} AS "createdAt",
  CASE WHEN h.automation_id IS NOT NULL THEN
    (SELECT json_build_object('id', r.id, 'projectId', r.place_id)
       FROM (SELECT) one LEFT JOIN automation r ON r.id = h.automation_id) END AS automation`;
const NAMED_TASK = "(COALESCE(h.new_value, h.old_value) #>> '{}')::uuid";
/** shows: SQL for a further condition on the id of a task that an entry names. */
export const historyFrom = (shows: (id: string) => string) => `task_history h
  CROSS JOIN LATERAL (
    SELECT CASE WHEN h.field IN ('blockedBy', 'blocks', 'parent', 'subtasks')
           THEN NOT (app.has_task_permission(${NAMED_TASK}, 'project.view')
                     AND ${shows(NAMED_TASK)})
           WHEN h.field IN ('section', 'position')
           THEN NOT app.has_project_permission(
             (COALESCE(h.new_value, h.old_value) ->> 'project')::uuid, 'project.view')
           WHEN h.field = 'projects'
           THEN NOT app.has_project_permission(
             (COALESCE(h.new_value, h.old_value) #>> '{}')::uuid, 'project.view')
           ELSE false END AS hidden) v`;
const HISTORY_FROM = historyFrom(() => "true");

/** Entries about the text of a task and about the task itself; all others are about its details. */
const CONTENT_FIELDS = ["created", "title", "description"];

/** The history of a task, in the order it happened or backwards. after is the id of an entry. */
export function listHistory(
  actor: Actor,
  taskId: string,
  input: {
    descending: boolean;
    limit: number;
    after: string | null;
    /** Whether the page begins with the entry `after` itself. */
    including?: boolean;
    /** All entries without it. */
    about?: "content" | "details";
  },
): Promise<ListHistoryResult> {
  if (!UUID.test(taskId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    const access = await client.query<{ allowed: boolean }>(
      `SELECT app.has_task_permission(id, 'project.history') AS allowed
         FROM task WHERE id = $1`,
      [taskId],
    );
    if (!access.rows[0]) return { status: "not_found" as const };
    if (!access.rows[0].allowed) return { status: "forbidden" as const };
    let last: string | null = null;
    if (input.after !== null) {
      const found = await client.query<{ seq: string }>(
        "SELECT seq FROM task_history WHERE task_id = $1 AND id = $2",
        [taskId, input.after],
      );
      if (!found.rows[0]) return { status: "invalid_cursor" as const };
      last = found.rows[0].seq;
    }
    const [compare, direction] = input.descending
      ? ["<", "DESC"]
      : [">", "ASC"];
    const result = await client.query<HistoryEntry>(
      `SELECT ${HISTORY_COLUMNS} FROM ${HISTORY_FROM}
        WHERE h.task_id = $1 AND ($2::bigint IS NULL OR h.seq ${compare}${input.including ? "=" : ""} $2)
          AND ($4::boolean IS NULL OR (h.field = ANY ($5::text[])) = $4)
        ORDER BY h.seq ${direction}
        LIMIT $3`,
      [
        taskId,
        last,
        input.limit + 1,
        input.about ? input.about === "content" : null,
        CONTENT_FIELDS,
      ],
    );
    const items = result.rows.slice(0, input.limit);
    return {
      status: "ok" as const,
      items,
      next: result.rows.length > input.limit ? items.at(-1)!.id : null,
    };
  });
}
