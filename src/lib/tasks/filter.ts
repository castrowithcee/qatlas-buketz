import type { PoolClient } from "pg";
import type { StatusCategory } from "@/lib/catalogs";
import { checkFieldFilter, fieldFilterSql, type Parameter } from "@/lib/fields";
import { IS_CLAIMED_SQL } from "./claim";
import { DEPENDENCY_SQL } from "./dependencies";
import type { InvalidTask } from "./index";
import type { Priority } from "./rules";
import { DEADLINE_END_SQL } from "./sql";

/**
 * Each filter matches any of its values, several filters all have to match. null matches a task
 * without a value.
 */
export type TaskFilter = {
  status?: string[];
  statusCategory?: StatusCategory[];
  type?: (string | null)[];
  label?: (string | null)[];
  assignee?: (string | null)[];
  priority?: Priority[];
  /** until is a calendar date (YYYY-MM-DD) in UTC, including that day. */
  deadline?: "overdue" | "none" | { until: string };
  /** Field id to the accepted values, null for the empty one. */
  customFields?: Record<string, unknown[]>;
  blocked?: boolean;
  claimed?: boolean;
  milestone?: boolean;
  /** Whether a required field is empty, also one that only a hidden project requires. */
  incomplete?: boolean;
  section?: (string | null)[];
  /** null matches a task without a parent. A hidden parent is one, but its id finds nothing. */
  parent?: (string | null)[];
};

function deadlineSql(
  deadline: NonNullable<TaskFilter["deadline"]>,
  parameter: Parameter,
): string {
  if (deadline === "none") {
    return "AND t.deadline_at IS NULL AND t.deadline_date IS NULL";
  }
  if (deadline === "overdue") {
    return `AND s.category = 'open' AND ${DEADLINE_END_SQL} < now()`;
  }
  const until = `${parameter(deadline.until)}::date`;
  // An instant at the following midnight already belongs to the next day.
  return `AND (t.deadline_date <= ${until}
            OR t.deadline_at < (${until} + 1)::timestamp AT TIME ZONE 'UTC')`;
}

/**
 * FROM and WHERE of the tasks of a project that match the filter, with the aliases tp, t and s.
 * List and counts share it. The join with task is what hides deleted tasks. The caller has checked
 * project.view.
 */
export async function filteredTasksSql(
  client: PoolClient,
  projectId: string,
  filter: TaskFilter,
  parameter: Parameter,
): Promise<InvalidTask | { status: "ok"; from: string }> {
  const checked = await checkFieldFilter(
    client,
    projectId,
    filter.customFields ?? {},
  );
  if (checked.status === "invalid") return checked;

  const any = (column: string, type: string, accepted?: string[]) =>
    accepted ? `AND ${column} = ANY (${parameter(accepted)}::${type}[])` : "";
  const anyOrNone = (column: string, accepted?: (string | null)[]) =>
    accepted
      ? `AND (${column} = ANY (${parameter(accepted.filter((id) => id !== null))}::uuid[])
          ${accepted.includes(null) ? `OR ${column} IS NULL` : ""})`
      : "";
  // As ids of the task, so that the policy is asked for the matching tasks only.
  const categories = (accepted: StatusCategory[]) =>
    `AND t.status_id = ANY (ARRAY(
           SELECT c.id FROM task_status c WHERE c.category = ANY (${parameter(accepted)}::text[])))`;
  const labels = (accepted: (string | null)[]) => {
    const of = "SELECT 1 FROM task_label tl WHERE tl.task_id = t.id";
    const ids = parameter(accepted.filter((id) => id !== null));
    return `AND (EXISTS (${of} AND tl.label_id = ANY (${ids}::uuid[]))
              ${accepted.includes(null) ? `OR NOT EXISTS (${of})` : ""})`;
  };

  const parents = (accepted: (string | null)[]) => {
    const ids = parameter(accepted.filter((id) => id !== null));
    return `AND (EXISTS (SELECT 1 FROM task_parent h
                          WHERE h.task_id = t.id AND h.parent_id = ANY (${ids}::uuid[]))
              ${accepted.includes(null) ? "OR NOT app.has_task_parent(t.id)" : ""})`;
  };

  return {
    status: "ok",
    from: `FROM task_project tp
         JOIN task t ON t.id = tp.task_id
         JOIN task_status s ON s.id = t.status_id
        WHERE tp.project_id = ${parameter(projectId)}
          ${any("t.status_id", "uuid", filter.status)}
          ${filter.statusCategory ? categories(filter.statusCategory) : ""}
          ${any("t.priority", "task_priority", filter.priority)}
          ${anyOrNone("t.type_id", filter.type)}
          ${filter.label ? labels(filter.label) : ""}
          ${anyOrNone("t.assignee_id", filter.assignee)}
          ${filter.deadline ? deadlineSql(filter.deadline, parameter) : ""}
          ${filter.blocked === undefined ? "" : `AND ${DEPENDENCY_SQL.blocked} = ${parameter(filter.blocked)}`}
          ${filter.claimed === undefined ? "" : `AND ${IS_CLAIMED_SQL} = ${parameter(filter.claimed)}`}
          ${filter.milestone === undefined ? "" : `AND t.milestone = ${parameter(filter.milestone)}`}
          ${filter.incomplete === undefined ? "" : `AND (t.id IN (SELECT app.incomplete_tasks(${parameter(projectId)}))) = ${parameter(filter.incomplete)}`}
          ${anyOrNone("tp.section_id", filter.section)}
          ${filter.parent ? parents(filter.parent) : ""}
          ${checked.filters
            .map((entry) => `AND ${fieldFilterSql(entry, "t.id", parameter)}`)
            .join(" ")}`,
  };
}
