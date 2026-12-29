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
  /** Everybody who sees the project, owners of the workspace too, and whom the task refers to, by name. */
  people: Person[];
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
    const members = await client.query<Person>(
      `SELECT u.id, u.name,
              u.id IN (SELECT app.accounts_with_permission(p.id, 'project.edit')
                         FROM unnest($1::uuid[]) AS p (id)) AS assignable
         FROM auth_user u
        WHERE u.id IN (SELECT app.accounts_with_permission(p.id, 'project.view')
                         FROM unnest($1::uuid[]) AS p (id))
        ORDER BY lower(u.name), u.id`,
      [places],
    );
    const people = members.rows;
    const add = (others: { id: string; name: string }[]) => {
      for (const { id, name } of others) {
        if (!people.some((person) => person.id === id)) {
          people.push({ id, name, assignable: false });
        }
      }
    };
    if (task) {
      const assignee = await client.query<{ id: string; name: string }>(
        `SELECT u.id, u.name FROM task t JOIN auth_user u ON u.id = t.assignee_id
          WHERE t.id = $1`,
        [task.id],
      );
      add(assignee.rows);
      add(await valueAccounts(client, { column: "task_id", id: task.id }));
    }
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
 * Everybody the tasks of a project name without seeing it, by name: people of another project of the
 * task and former members. Null when the actor does not see the project.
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
    const members = await client.query<{ id: string }>(
      "SELECT app.accounts_with_permission($1, 'project.view') AS id",
      [projectId],
    );
    const known = new Set(members.rows.map(({ id }) => id));
    const named = [
      ...assignees.rows,
      ...(await projectTaskAccounts(client, projectId)),
    ];
    return [...new Map(named.map((person) => [person.id, person])).values()]
      .filter(({ id }) => !known.has(id))
      .sort((a, b) => a.name.localeCompare(b.name, "de"));
  });
}
