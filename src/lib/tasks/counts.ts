import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { fieldGroupSql, type Parameter } from "@/lib/fields";
import { clientHasProjectPermission } from "@/lib/permissions";
import { filteredTasksSql, type TaskFilter } from "./filter";
import type { InvalidTask } from "./index";
import type { TaskGrouping } from "./rules";

export const GROUP_SQL: Record<Extract<TaskGrouping, string>, string> = {
  section: "tp.section_id",
  status: "t.status_id",
  assignee: "t.assignee_id",
  agent: "t.agent_id",
  priority: "t.priority",
  type: "t.type_id",
};

export type TaskGroup = {
  /** Id, priority or checkbox state; null for the tasks without a value. */
  value: string | boolean | null;
  count: number;
};

export type CountTasksResult =
  { status: "ok"; groups: TaskGroup[] } | { status: "not_found" } | InvalidTask;

/** How many tasks of listTasksPage with the same filter fall into each group, empty ones left out. */
export function countTaskGroups(
  actor: Actor,
  projectId: string,
  input: { filter: TaskFilter; groupBy: TaskGrouping },
): Promise<CountTasksResult> {
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasProjectPermission(client, projectId, "project.view"))
    ) {
      return { status: "not_found" as const };
    }
    const values: unknown[] = [];
    const parameter: Parameter = (value) => `$${values.push(value)}`;
    const matching = await filteredTasksSql(
      client,
      projectId,
      input.filter,
      parameter,
    );
    if (matching.status === "invalid") return matching;
    const { groupBy } = input;
    const group =
      typeof groupBy === "object"
        ? await fieldGroupSql(
            client,
            projectId,
            groupBy.fieldId,
            "t.id",
            parameter,
          )
        : `to_jsonb(${GROUP_SQL[groupBy]})`;
    if (!group) {
      return {
        status: "invalid" as const,
        field: "groupBy",
        message:
          "Not a single_select, person or checkbox field of the tasks in this project.",
      };
    }
    const result = await client.query<TaskGroup>(
      `SELECT g.value, count(*)::integer AS count
         FROM (SELECT ${group} AS value ${matching.from}) g
        GROUP BY g.value
        ORDER BY g.value NULLS LAST`,
      values,
    );
    return { status: "ok" as const, groups: result.rows };
  });
}
