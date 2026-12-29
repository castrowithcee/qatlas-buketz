import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { projectTaskAccounts, valueAccounts } from "@/lib/fields";
import { clientHasProjectPermission } from "@/lib/permissions";
import {
  selectAssignableAgents,
  selectViewAgents,
  type OfferedAgent,
} from "./agent";
import { HIDDEN_FIELDS_SQL, selectTask, type Task } from "./index";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Person = {
  id: string;
  name: string;
  /** Whether a task of the project can be assigned to the account. */
  assignable: boolean;
};

export type TaskView = {
  task: Task | null;
  /** Whether the actor may edit the task, without one whether it may create tasks here. */
  canEdit: boolean;
  /** Whom the task names as responsible or in a field; nobody for a new one. */
  people: { id: string; name: string }[];
  /** The agents that can be entered. */
  agents: OfferedAgent[];
  /** Of the custom fields of the project the ones that do not count for the task. */
  hiddenFields: string[];
};

/**
 * What the pages of a project show of one task, or of a new one. Null when the actor does not see
 * the project or the task is not part of it.
 */
export function getTaskView(
  actor: Actor,
  projectId: string,
  taskId: string | null,
): Promise<TaskView | null> {
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasProjectPermission(client, projectId, "project.view"))
    ) {
      return null;
    }
    let task: Task | null = null;
    let canEdit: boolean;
    let places = [projectId];
    let hiddenFields: string[] = [];
    if (taskId === null) {
      canEdit = await clientHasProjectPermission(
        client,
        projectId,
        "project.edit",
      );
    } else {
      if (!UUID.test(taskId)) return null;
      const found = await client.query<{
        editable: boolean;
        places: string[];
        hiddenFields: string[];
      }>(
        `SELECT app.has_task_permission(tp.task_id, 'project.edit') AS editable,
                -- One in a personal area may only show the task. Then those of the team count.
                CASE WHEN tp.grants THEN ARRAY[tp.project_id]
                     ELSE ARRAY(SELECT o.project_id FROM task_project o
                                 WHERE o.task_id = tp.task_id AND o.grants) END AS places,
                ${HIDDEN_FIELDS_SQL} AS "hiddenFields"
           FROM task_project tp WHERE tp.task_id = $1 AND tp.project_id = $2`,
        [taskId, projectId],
      );
      if (!found.rows[0]) return null;
      ({ editable: canEdit, places, hiddenFields } = found.rows[0]);
      task = (await selectTask(client, taskId)) as Task | null;
      // The assignment of a deleted task is still there.
      if (!task) return null;
    }
    const assignee =
      task?.assignee &&
      (await client.query<{ id: string; name: string }>(
        "SELECT id, name FROM auth_user WHERE id = $1",
        [task.assignee],
      ));
    const named = [
      ...(assignee ? assignee.rows : []),
      ...(task
        ? await valueAccounts(client, { column: "task_id", id: task.id })
        : []),
    ];
    const people = [
      ...new Map(named.map((person) => [person.id, person])).values(),
    ];
    const agents = canEdit ? await selectAssignableAgents(client, places) : [];
    return { task, canEdit, people, agents, hiddenFields };
  });
}

/** The agents a view of the project offers, see selectViewAgents. */
export function listViewAgents(
  actor: Actor,
  projectId: string,
): Promise<OfferedAgent[]> {
  return withActingAccount(actor, (client) =>
    selectViewAgents(client, [projectId]),
  );
}

/**
 * Everybody who sees the project, owners of the workspace too, by name. Null when the actor does not see it. For finding
 * people by the names in a file and for telling names there. A page never gets them, see src/lib/people/.
 */
export function listProjectPeople(
  actor: Actor,
  projectId: string,
): Promise<Person[] | null> {
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasProjectPermission(client, projectId, "project.view"))
    ) {
      return null;
    }
    const { rows } = await client.query<Person>(
      `SELECT u.id, u.name,
              u.id IN (SELECT app.accounts_with_permission($1, 'project.edit')) AS assignable
         FROM auth_user u
        WHERE u.id IN (SELECT app.accounts_with_permission($1, 'project.view'))
        ORDER BY lower(u.name), u.id`,
      [projectId],
    );
    return rows;
  });
}

/**
 * Whom the tasks of a project name although a search for those who see it does not find them, by name: people of another
 * project of the task, former members and locked accounts. Null when the actor does not see the project.
 */
export function listOutsidePeople(
  actor: Actor,
  projectId: string,
): Promise<{ id: string; name: string }[] | null> {
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasProjectPermission(client, projectId, "project.view"))
    ) {
      return null;
    }
    const assignees = await client.query<{ id: string; name: string }>(
      `SELECT DISTINCT u.id, u.name
         FROM task_project tp
         JOIN task t ON t.id = tp.task_id
         JOIN auth_user u ON u.id = t.assignee_id
        WHERE tp.project_id = $1`,
      [projectId],
    );
    const named = [
      ...assignees.rows,
      ...(await projectTaskAccounts(client, projectId)),
    ];
    // Asked only for those who are named, as the right of everybody takes long.
    const found = await client.query<{ id: string }>(
      `SELECT u.id FROM auth_user u
        WHERE u.id = ANY ($1::uuid[]) AND u.locked_at IS NULL
          AND app.account_holds_where_seen(u.id, ARRAY[$2::uuid], 'project.view')`,
      [[...new Set(named.map(({ id }) => id))], projectId],
    );
    const known = new Set(found.rows.map(({ id }) => id));
    return [...new Map(named.map((person) => [person.id, person])).values()]
      .filter(({ id }) => !known.has(id))
      .sort((a, b) => a.name.localeCompare(b.name, "de"));
  });
}
