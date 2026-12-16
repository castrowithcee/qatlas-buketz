import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { valueAccounts } from "@/lib/fields";
import { clientHasProjectPermission } from "@/lib/permissions";
import { selectTask, type Task } from "./index";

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
  /** The members of the project and everybody the task refers to, by name. */
  people: Person[];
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
    if (taskId === null) {
      canEdit = await clientHasProjectPermission(
        client,
        projectId,
        "project.edit",
      );
    } else {
      if (!UUID.test(taskId)) return null;
      const found = await client.query<{ editable: boolean }>(
        `SELECT app.has_task_permission(task_id, 'project.edit') AS editable
           FROM task_project WHERE task_id = $1 AND project_id = $2`,
        [taskId, projectId],
      );
      if (!found.rows[0]) return null;
      canEdit = found.rows[0].editable;
      task = (await selectTask(client, taskId)) as Task | null;
      // The assignment of a deleted task is still there.
      if (!task) return null;
    }
    const members = await client.query<Person>(
      `SELECT u.id, u.name,
              EXISTS (SELECT 1 FROM role_permission p
                       WHERE p.role_id = m.role_id AND p.permission = 'project.edit') AS assignable
         FROM project_member m JOIN auth_user u ON u.id = m.user_id
        WHERE m.project_id = $1
        ORDER BY lower(u.name), u.id`,
      [projectId],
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
    return { task, canEdit, people };
  });
}
