import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import type { StatusCategory } from "@/lib/catalogs";
import {
  checkFieldFilter,
  fieldFilterSql,
  type FieldFilter,
  type Parameter,
} from "@/lib/fields";
import { ACTING_AGENT, ACTING_AGENT_SQL } from "./agent";
import { IS_CLAIMED_SQL } from "./claim";
import { DEPENDENCY_SQL } from "./dependencies";
import type { InvalidTask } from "./index";
import type { DeadlinePeriod, DueGroup, Priority } from "./rules";
import { DEADLINE_END_SQL, DEADLINE_PERIOD_SQL, DUE_GROUP_SQL } from "./sql";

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
  /** Ids of agents, also of others, or "me" for the one that acts. */
  agent?: (string | null)[];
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

/**
 * The same over all projects of a workspace. Ids that do not exist and those that the actor does not
 * see both match nothing.
 */
export type WorkspaceTaskFilter = Omit<TaskFilter, "deadline"> & {
  /** Without it the tasks of all projects that are not archived. */
  project?: string[];
  /** Account ids, "me" for the acting account, null for tasks of nobody. */
  assignee?: (string | null)[];
  deadline?: TaskFilter["deadline"] | DeadlinePeriod;
  due?: DueGroup[];
};

function deadlineSql(
  deadline: NonNullable<WorkspaceTaskFilter["deadline"]>,
  parameter: Parameter,
): string {
  if (deadline === "none") {
    return "AND t.deadline_at IS NULL AND t.deadline_date IS NULL";
  }
  if (deadline === "overdue") {
    return `AND s.category = 'open' AND ${DEADLINE_END_SQL} < now()`;
  }
  if (typeof deadline === "string") {
    return `AND ${DEADLINE_PERIOD_SQL} = ${parameter(deadline)}`;
  }
  const until = `${parameter(deadline.until)}::date`;
  // An instant at the following midnight already belongs to the next day.
  return `AND (t.deadline_date <= ${until}
            OR t.deadline_at < (${until} + 1)::timestamp AT TIME ZONE 'UTC')`;
}

const anySql = (
  column: string,
  type: string,
  accepted: string[] | undefined,
  parameter: Parameter,
) =>
  accepted ? `AND ${column} = ANY (${parameter(accepted)}::${type}[])` : "";
const anyOrNoneSql = (
  column: string,
  accepted: (string | null)[] | undefined,
  parameter: Parameter,
) =>
  accepted
    ? `AND (${column} = ANY (${parameter(accepted.filter((id) => id !== null))}::uuid[])
          ${accepted.includes(null) ? `OR ${column} IS NULL` : ""})`
    : "";

/** An unknown id finds nothing, and so does "me" in a session. */
function agentSql(
  accepted: (string | null)[] | undefined,
  parameter: Parameter,
): string {
  if (!accepted) return "";
  const ids = accepted.filter((id) => id !== null && id !== ACTING_AGENT);
  const any = [
    ...(ids.length > 0 ? [`t.agent_id = ANY (${parameter(ids)}::uuid[])`] : []),
    ...(accepted.includes(ACTING_AGENT)
      ? [`t.agent_id = ${ACTING_AGENT_SQL}`]
      : []),
    ...(accepted.includes(null) ? ["t.agent_id IS NULL"] : []),
  ];
  return `AND (${any.join(" OR ")})`;
}

/** Where the conditions read what does not stand at the task itself. */
type Source = {
  labels: string;
  hasLabel: string;
  blocked: string;
  claimed: string;
  hasParent: string;
  wholeWorkspace: boolean;
};
const PROJECT: Source = {
  labels: "task_label",
  hasLabel: "EXISTS (SELECT 1 FROM task_label tl WHERE tl.task_id = t.id)",
  blocked: DEPENDENCY_SQL.blocked,
  claimed: IS_CLAIMED_SQL,
  hasParent: "app.has_task_parent(t.id)",
  wholeWorkspace: false,
};
// The views of the migration "aufgaben_im_workspace".
const WORKSPACE: Source = {
  labels: "visible_task_label",
  hasLabel: "t.has_label",
  blocked: "t.blocked",
  claimed: "t.claimed",
  hasParent: "t.has_parent",
  wholeWorkspace: true,
};

/** The conditions on the task t and its status s that every list shares. */
function conditionsSql(
  filter: WorkspaceTaskFilter,
  fields: FieldFilter[],
  source: Source,
  parameter: Parameter,
): string {
  /** One of the ids, or none at all where null is accepted. */
  const oneOf = (
    accepted: (string | null)[],
    has: (ids: string) => string,
    hasAny: string,
  ) => {
    const ids = accepted.filter((id) => id !== null);
    const any = ids.length > 0 ? has(`${parameter(ids)}::uuid[]`) : "false";
    return `AND (${accepted.includes(null) ? `NOT ${hasAny} OR ` : ""}${any})`;
  };
  return `${anySql("t.status_id", "uuid", filter.status, parameter)}
          ${anySql("t.priority", "task_priority", filter.priority, parameter)}
          ${anyOrNoneSql("t.type_id", filter.type, parameter)}
          ${
            filter.label
              ? oneOf(
                  filter.label,
                  (ids) =>
                    `EXISTS (SELECT 1 FROM ${source.labels} tl WHERE tl.task_id = t.id AND tl.label_id = ANY (${ids}))`,
                  source.hasLabel,
                )
              : ""
          }
          ${anyOrNoneSql("t.assignee_id", filter.assignee, parameter)}
          ${agentSql(filter.agent, parameter)}
          ${filter.deadline ? deadlineSql(filter.deadline, parameter) : ""}
          ${filter.due ? `AND ${DUE_GROUP_SQL} = ANY (${parameter(filter.due)}::text[])` : ""}
          ${filter.blocked === undefined ? "" : `AND ${source.blocked} = ${parameter(filter.blocked)}`}
          ${filter.claimed === undefined ? "" : `AND ${source.claimed} = ${parameter(filter.claimed)}`}
          ${filter.milestone === undefined ? "" : `AND t.milestone = ${parameter(filter.milestone)}`}
          ${
            filter.parent
              ? oneOf(
                  filter.parent,
                  (ids) =>
                    `EXISTS (SELECT 1 FROM task_parent h WHERE h.task_id = t.id AND h.parent_id = ANY (${ids}))`,
                  source.hasParent,
                )
              : ""
          }
          ${fields
            .map(
              (entry) =>
                `AND ${fieldFilterSql(entry, "t.id", parameter, source)}`,
            )
            .join(" ")}`;
}

/**
 * Whether the actor may know when the tasks of these projects changed, deleted ones too. The history of
 * one that a project in a personal area only shows is that of the projects of the team.
 */
export async function seesTimes(
  client: PoolClient,
  projectIds: string[],
): Promise<boolean> {
  const { rows } = await client.query<{ sees: boolean }>(
    `SELECT NOT EXISTS (SELECT unnest($1::uuid[])
                        EXCEPT SELECT app.places_with_permission('project.history'))
        AND NOT EXISTS (SELECT 1 FROM task_project tp
                         WHERE tp.project_id = ANY ($1::uuid[]) AND NOT tp.grants
                           AND NOT app.has_task_project_permission(tp.task_id, 'project.history')) AS sees`,
    [projectIds],
  );
  return rows[0]!.sees;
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
    { projectId },
    filter.customFields ?? {},
  );
  if (checked.status === "invalid") return checked;

  // As ids of the task, so that the policy is asked for the matching tasks only.
  const categories = (accepted: StatusCategory[]) =>
    `AND t.status_id = ANY (ARRAY(
           SELECT c.id FROM task_status c WHERE c.category = ANY (${parameter(accepted)}::text[])))`;

  return {
    status: "ok",
    from: `FROM task_project tp
         JOIN task t ON t.id = tp.task_id
         JOIN task_status s ON s.id = t.status_id
        WHERE tp.project_id = ${parameter(projectId)}
          ${filter.statusCategory ? categories(filter.statusCategory) : ""}
          ${conditionsSql(filter, checked.filters, PROJECT, parameter)}
          ${filter.incomplete === undefined ? "" : `AND (t.id IN (SELECT app.incomplete_tasks(${parameter(projectId)}))) = ${parameter(filter.incomplete)}`}
          ${anyOrNoneSql("tp.section_id", filter.section, parameter)}`,
  };
}

export type WorkspaceTasksSql = {
  status: "ok";
  /**
   * FROM and WHERE of the matching tasks, each of them once, with the aliases t and s and what join
   * adds. A join that uses placed itself takes the place of the condition on the projects.
   */
  from: (join?: string, joinsPlaced?: boolean) => string;
  /**
   * Condition on the assignment tp of a task: in one of the projects that count, and there in one of
   * the sections asked for. Visible ones only, by the policy.
   */
  placed: () => string;
  /** The projects that count: visible, and the ones asked for or all that are not archived. */
  places: string[];
};

/** What the list of a workspace and its counts share. The caller has checked the membership. */
export async function workspaceTasksSql(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  filter: WorkspaceTaskFilter,
  parameter: Parameter,
): Promise<InvalidTask | WorkspaceTasksSql> {
  const checked = await checkFieldFilter(
    client,
    { workspaceId },
    filter.customFields ?? {},
  );
  if (checked.status === "invalid") return checked;

  // Asked on their own, because the planner needs to know how many there are: with a few it starts
  // from them, with many it goes through all tasks.
  const ids = async (sql: string, wanted: string[] | null) =>
    (await client.query<{ id: string }>(sql, [workspaceId, wanted])).rows.map(
      ({ id }) => id,
    );
  const places = await ids(
    `SELECT p.id FROM project p
      WHERE p.workspace_id = $1
        AND CASE WHEN $2::uuid[] IS NULL THEN p.archived_at IS NULL ELSE p.id = ANY ($2::uuid[]) END`,
    filter.project ?? null,
  );
  const statuses =
    filter.statusCategory &&
    (await ids(
      "SELECT c.id FROM task_status c WHERE c.workspace_id = $1 AND c.category = ANY ($2::text[])",
      filter.statusCategory,
    ));

  // A parameter that no part of the statement uses would be an error, hence only on demand.
  let placedSql: string | undefined;
  const placed = () =>
    (placedSql ??= `tp.project_id = ANY (${parameter(places)}::uuid[])
          ${anyOrNoneSql("tp.section_id", filter.section, parameter)}`);
  const conditions = `t.workspace_id = ${parameter(workspaceId)}
          ${anySql("t.status_id", "uuid", statuses, parameter)}
          ${conditionsSql(
            {
              ...filter,
              assignee: filter.assignee?.map((id) =>
                id === "me" ? actor.accountId : id,
              ),
            },
            checked.filters,
            WORKSPACE,
            parameter,
          )}
          ${filter.incomplete === undefined ? "" : `AND (t.id IN (SELECT app.incomplete_workspace_tasks(${parameter(workspaceId)}))) = ${parameter(filter.incomplete)}`}`;
  return {
    status: "ok",
    from: (join = "", joinsPlaced = false) =>
      `FROM visible_task t
         JOIN task_status s ON s.id = t.status_id
         ${join}
        WHERE ${conditions}
          ${
            joinsPlaced
              ? ""
              : `AND EXISTS (SELECT 1 FROM task_project tp WHERE tp.task_id = t.id AND ${placed()})`
          }`,
    placed,
    places,
  };
}
