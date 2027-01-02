import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { notInList } from "@/lib/catalogs/rules";

/**
 * The lists of statuses and of types that apply to a task: those of the project it was created in as long as it is
 * there, otherwise of the one it has been in for longest. The database finds them, also where the actor does not see
 * that project, and nothing here may tell of it.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A task, or the project in which a new one is created. */
export type ListOwner = { taskId: string } | { projectId: string };

const ENTRIES = {
  status: { table: "task_status", column: "status_list_id" },
  type: { table: "task_type", column: "type_list_id" },
} as const;
export type ListedField = keyof typeof ENTRIES;

/**
 * Keeps the lists that the project uses and their ids until the end, for a task that comes into it with a status or
 * type of them. Before any lock on a task, and behind that of the hierarchy: app.lock_project_lists waits for it and
 * then locks the tasks.
 */
export const holdLists = (
  client: PoolClient,
  projectId: string,
): Promise<unknown> =>
  client.query(
    "SELECT pg_advisory_xact_lock_shared(hashtextextended('project_lists:' || $1::uuid, 0))",
    [projectId],
  );

/** SQL for the one row with both lists, and its parameter. */
const listsOf = (of: ListOwner): [string, string] =>
  "taskId" in of
    ? [
        "SELECT status_list_id, type_list_id FROM app.task_lists(ARRAY[$1::uuid])",
        of.taskId,
      ]
    : [
        "SELECT status_list_id, type_list_id FROM project WHERE id = $1",
        of.projectId,
      ];

/** The ids of both lists; null when the actor does not see the task or project. */
export async function selectLists(
  client: PoolClient,
  of: ListOwner,
): Promise<Record<ListedField, string> | null> {
  const [lists, id] = listsOf(of);
  const { rows } = await client.query<Record<ListedField, string>>(
    `SELECT l.status_list_id AS status, l.type_list_id AS type FROM (${lists}) l`,
    [id],
  );
  return rows[0] ?? null;
}

/**
 * Why the status or type cannot be chosen anew, null when it can. Only for an entry of another list that the actor
 * sees it names those to choose from: any other one is as good as unknown.
 */
export async function refuseEntry(
  client: PoolClient,
  workspaceId: string,
  of: ListOwner,
  field: ListedField,
  entryId: string,
): Promise<string | null> {
  const { table, column } = ENTRIES[field];
  const [lists, id] = listsOf(of);
  const { rows } = UUID.test(entryId)
    ? await client.query<{ active: boolean; list: string; listed: boolean }>(
        `SELECT e.active, l.${column} AS list, e.list_id = l.${column} AS listed
           FROM (${lists}) l JOIN ${table} e ON e.id = $2 AND e.workspace_id = $3`,
        [id, entryId, workspaceId],
      )
    : { rows: [] };
  const entry = rows[0];
  if (entry && !entry.listed) {
    const choices = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM ${table} WHERE list_id = $1 AND active ORDER BY position, id`,
      [entry.list],
    );
    return notInList(field, choices.rows);
  }
  if (entry?.active) return null;
  return field === "status"
    ? "Not an active status of this workspace."
    : "Not an active task type of this workspace.";
}

/**
 * The status or type that stands for this one in the lists that apply to the task, see app.status_in_list; null when
 * nothing does.
 */
export async function selectInTaskLists(
  client: PoolClient,
  taskId: string,
  field: ListedField,
  entryId: string,
): Promise<string | null> {
  const { rows } = await client.query<{ id: string | null }>(
    `SELECT app.${field}_in_list($1, l.${ENTRIES[field].column}) AS id FROM app.task_lists(ARRAY[$2::uuid]) l`,
    [entryId, taskId],
  );
  return rows[0]?.id ?? null;
}

/**
 * The same for the status and type of many tasks at once, by task. What is not named or has nothing that stands for it
 * is null.
 */
export async function selectAllInTaskLists(
  client: PoolClient,
  wanted: ({ taskId: string } & Record<ListedField, string | null>)[],
): Promise<Map<string, Record<ListedField, string | null>>> {
  if (wanted.length === 0) return new Map();
  const { rows } = await client.query<
    { taskId: string } & Record<ListedField, string | null>
  >(
    `SELECT w.task AS "taskId", app.status_in_list(w.status, l.status_list_id) AS status,
            app.type_in_list(w.type, l.type_list_id) AS type
       FROM unnest($1::uuid[], $2::uuid[], $3::uuid[]) AS w (task, status, type)
       JOIN app.task_lists($1::uuid[]) l ON l.task_id = w.task`,
    [
      wanted.map(({ taskId }) => taskId),
      wanted.map(({ status }) => status),
      wanted.map(({ type }) => type),
    ],
  );
  return new Map(rows.map(({ taskId, ...found }) => [taskId, found]));
}

/** The list of types that applies to each task that the actor sees, by task. */
export async function getTypeLists(
  actor: Actor,
  taskIds: string[],
): Promise<Record<string, string>> {
  if (taskIds.length === 0) return {};
  const { rows } = await withActingAccount(actor, (client) =>
    client.query<{ task: string; list: string }>(
      "SELECT task_id AS task, type_list_id AS list FROM app.task_lists($1::uuid[])",
      [taskIds],
    ),
  );
  return Object.fromEntries(rows.map(({ task, list }) => [task, list]));
}

/** The list of statuses or of types that applies to a task, and where its entries can be changed. */
export type TaskList = {
  id: string;
  /** Whether a project has it for itself. */
  isOwn: boolean;
};
export type TaskLists = Record<ListedField, TaskList> & {
  /**
   * The project whose lists these are, as far as the actor manages it: an own list is changed there, and one of the
   * workspace can become its own. Null also when it may be one that the actor does not see.
   */
  manages: { id: string; name: string } | null;
};

/** What an open task needs to know of its lists; null when the actor does not see it. */
export async function getTaskLists(
  actor: Actor,
  taskId: string,
): Promise<TaskLists | null> {
  if (!UUID.test(taskId)) return null;
  const { rows } = await withActingAccount(actor, (client) =>
    client.query<{ lists: TaskLists }>(
      // A list that the actor does not see is the own one of a project. The order is that of app.task_homes, and only
      // the project of origin is certain while further ones are hidden.
      `SELECT json_build_object(
                'status', json_build_object('id', l.status_list_id, 'isOwn', s.id IS NULL OR s.project_id IS NOT NULL),
                'type', json_build_object('id', l.type_list_id, 'isOwn', y.id IS NULL OR y.project_id IS NOT NULL),
                'manages', CASE WHEN h.is_certain AND h.fits AND app.has_place_permission(h.id, 'project.manage')
                                THEN json_build_object('id', h.id, 'name', h.name) END) AS lists
         FROM app.task_lists(ARRAY[$1::uuid]) l
         LEFT JOIN status_list s ON s.id = l.status_list_id
         LEFT JOIN type_list y ON y.id = l.type_list_id
         LEFT JOIN LATERAL (
           SELECT p.id, p.name,
                  n.task_id IS NOT NULL OR p.id IN (s.project_id, y.project_id)
                    OR app.count_hidden_projects(tp.task_id) = 0 AS is_certain,
                  p.status_list_id = l.status_list_id AND p.type_list_id = l.type_list_id AS fits
             FROM task_project tp
             JOIN project p ON p.id = tp.project_id
             LEFT JOIN task_number n ON n.task_id = tp.task_id AND n.project_id = tp.project_id AND n.is_origin
            WHERE tp.task_id = $1
            ORDER BY p.id IN (s.project_id, y.project_id) IS NOT TRUE, n.task_id IS NULL, tp.created_at, tp.project_id
            LIMIT 1) h ON true`,
      [taskId],
    ),
  );
  return rows[0]?.lists ?? null;
}

/**
 * The statuses and types that stand for these in the lists of the project, see app.status_in_list. Null where none is
 * named, nothing stands for it or the actor does not see the project.
 */
export async function getInProjectLists(
  actor: Actor,
  projectId: string,
  wanted: Partial<Record<ListedField, string>>,
): Promise<Record<ListedField, string | null>> {
  const none = { status: null, type: null };
  const id = (value: string | undefined) =>
    value && UUID.test(value) ? value : null;
  if (!UUID.test(projectId) || (!id(wanted.status) && !id(wanted.type))) {
    return none;
  }
  const { rows } = await withActingAccount(actor, (client) =>
    client.query<Record<ListedField, string | null>>(
      `SELECT app.status_in_list($2::uuid, status_list_id) AS status,
              app.type_in_list($3::uuid, type_list_id) AS type
         FROM project WHERE id = $1`,
      [projectId, id(wanted.status), id(wanted.type)],
    ),
  );
  return rows[0] ?? none;
}

/** SQL for the status that a new task in the project, itself SQL, gets when none is named. */
export const firstOpenStatusSql = (project: string) => `(
  SELECT s.id FROM task_status s
   WHERE s.list_id = (SELECT p.status_list_id FROM project p WHERE p.id = ${project})
     AND s.active AND s.category = 'open'
   ORDER BY s.position, s.id LIMIT 1)`;

/**
 * After tasks came into a project or left one, under the locks of that: gives those whose lists are others now a status
 * and a type of these, with their history. Returns them, their version has risen. Call it before anything is recorded.
 */
export async function fitTasks(
  client: PoolClient,
  taskIds: string[],
): Promise<string[]> {
  if (taskIds.length === 0) return [];
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM app.fit_moved_tasks($1::uuid[]) AS r (id)",
    [taskIds],
  );
  return rows.map(({ id }) => id);
}
