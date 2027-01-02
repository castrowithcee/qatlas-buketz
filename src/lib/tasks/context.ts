import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { knownPersonName } from "@/lib/people";

/**
 * What the ids of a task are called and where it lies, for a reader that would otherwise ask for each of these
 * on its own. Only for a task that the actor has read.
 */

export const TASK_CONTEXT_FIELDS = ["workspaceId", "names"] as const;

export type TaskNames = {
  status: string;
  type: string | null;
  labels: string[];
  /** Null for nobody, and for somebody the actor does not find among the people of the workspace. */
  assignee: string | null;
};
export type TaskContext = {
  workspaceId?: string;
  /** Null when the actor does not see the catalogs of the workspace. */
  names?: TaskNames | null;
};

export function getTaskContext(
  actor: Actor,
  taskId: string,
  fields: readonly string[],
): Promise<TaskContext> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      workspaceId: string;
      assignee: string | null;
      names: Omit<TaskNames, "assignee"> | null;
    }>(
      `SELECT t.workspace_id AS "workspaceId", t.assignee_id AS assignee,
              CASE WHEN app.is_workspace_member(t.workspace_id) THEN json_build_object(
                'status', s.name,
                'type', (SELECT x.name FROM task_type x WHERE x.id = t.type_id),
                'labels', (SELECT COALESCE(json_agg(l.name ORDER BY l.position, l.id), '[]'::json)
                             FROM task_label tl JOIN label l ON l.id = tl.label_id WHERE tl.task_id = t.id))
              END AS names
         FROM task t JOIN task_status s ON s.id = t.status_id
        WHERE t.id = $1`,
      [taskId],
    );
    const found = rows[0];
    if (!found) return {};
    const context: TaskContext = {};
    if (fields.includes("workspaceId")) context.workspaceId = found.workspaceId;
    if (fields.includes("names")) {
      context.names = found.names && {
        ...found.names,
        assignee:
          found.assignee &&
          (await knownPersonName(
            client,
            actor,
            found.workspaceId,
            found.assignee,
          )),
      };
    }
    return context;
  });
}
