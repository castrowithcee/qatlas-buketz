import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { clientHasProjectPermission } from "@/lib/permissions";
import { DEPENDENT_TASK_SQL, type DependentTask } from "./dependencies";
import { TITLE_MAX_LENGTH } from "./rules";
import { selectByShortId } from "./short-id";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SEARCH_LIMIT = 20;

export type SearchTasksResult = {
  items: DependentTask[];
  /** Whether more tasks match than are listed. */
  more: boolean;
};

/**
 * The tasks of a project whose title contains the text, without the task `except`. The one whose short id the text is
 * comes first, the number alone is enough. Null when the actor does not see the project.
 */
export function searchTasks(
  actor: Actor,
  projectId: string,
  text: string,
  except: string | null = null,
): Promise<SearchTasksResult | null> {
  if (!UUID.test(projectId)) return Promise.resolve(null);
  const wanted = text.trim();
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasProjectPermission(client, projectId, "project.view"))
    ) {
      return null;
    }
    if (!wanted || wanted.length > TITLE_MAX_LENGTH || wanted.includes("\0")) {
      return { items: [], more: false };
    }
    const named = (await selectByShortId(client, [wanted], { projectId })).get(
      wanted,
    );
    // The join with task is what hides deleted tasks.
    const result = await client.query<{ json: DependentTask }>(
      `SELECT ${DEPENDENT_TASK_SQL} AS json
         FROM task_project tp
         JOIN task o ON o.id = tp.task_id
         JOIN task_status os ON os.id = o.status_id
        WHERE tp.project_id = $1 AND (o.title ILIKE $2 OR o.id = ANY ($5::uuid[])) AND o.id IS DISTINCT FROM $3
        ORDER BY o.id = ANY ($5::uuid[]) DESC, lower(o.title), o.id
        LIMIT $4`,
      [
        projectId,
        `%${wanted.replace(/[\\%_]/g, "\\$&")}%`,
        except,
        SEARCH_LIMIT + 1,
        named?.map(({ taskId }) => taskId) ?? [],
      ],
    );
    return {
      items: result.rows.slice(0, SEARCH_LIMIT).map(({ json }) => json),
      more: result.rows.length > SEARCH_LIMIT,
    };
  });
}

export type TaskLink = {
  id: string;
  /** A project of the task that the actor sees, the given one if the task is in it. */
  projectId: string | null;
  /** Whether the actor may edit the task. */
  editable: boolean;
  version: number;
  status: string;
};

/** Where the actor can open each of the tasks it sees, and which of them it may edit. */
export function getTaskLinks(
  actor: Actor,
  projectId: string,
  taskIds: string[],
): Promise<TaskLink[]> {
  const ids = taskIds.filter((id) => UUID.test(id));
  if (!UUID.test(projectId) || ids.length === 0) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const result = await client.query<TaskLink>(
      `SELECT t.id, app.has_task_permission(t.id, 'project.edit') AS editable,
              t.version, t.status_id AS status,
              (SELECT tp.project_id FROM task_project tp
                WHERE tp.task_id = t.id
                  AND app.has_project_permission(tp.project_id, 'project.view')
                ORDER BY (tp.project_id = $1) DESC, tp.project_id
                LIMIT 1) AS "projectId"
         FROM task t WHERE t.id = ANY ($2::uuid[])`,
      [projectId, ids],
    );
    return result.rows;
  });
}
