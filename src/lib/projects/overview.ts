import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  checkFieldFilter,
  fieldFilterSql,
  notInScope,
  projectFieldGroup,
  projectFieldSort,
  type InvalidFieldValue,
  type Parameter,
} from "@/lib/fields";
import { isSortKey } from "@/lib/tasks";
import {
  PROJECT_COLUMNS,
  withProgress,
  type Project,
  type ProjectLead,
} from "./index";
import type {
  ProjectArchiveFilter,
  ProjectGrouping,
  ProjectOrder,
  TargetDateFilter,
} from "./overview-rules";

/**
 * The projects of a workspace that the actor sees, filtered, sorted and counted. Row level security
 * decides which those are, for projects, tasks and memberships alike. Those in personal areas belong
 * to these and are only found by asking for them.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Length of a text sort key, it travels in the cursor. */
const KEY_LENGTH = 100;

/**
 * Each filter matches any of its values, several filters all have to match. null matches a project
 * without a value. Ids that do not exist and those the actor does not see match nothing.
 */
export type ProjectFilter = {
  status?: (string | null)[];
  /** Account ids, "me" for the acting account. */
  lead?: (string | null)[];
  /** Members of the project, own or through a group; "me" for the acting account. */
  member?: string[];
  responsibleGroup?: (string | null)[];
  targetDate?: TargetDateFilter;
  /**
   * Those in these personal areas, null for the ones of the team, or "any" for both. Without it those
   * of the team alone.
   */
  personalAreaId?: "any" | (string | null)[];
  /** Without it all, archived ones included. */
  archive?: ProjectArchiveFilter;
  /** Only those in which the actor may edit. */
  editable?: "true";
  /** Field id to the accepted values, null for the empty one. */
  customFields?: Record<string, unknown[]>;
};

/** Sort key of the last entry of a page, then its id. */
export type ProjectPageCursor = { key: string | null; id: string };

export type OverviewProject = Project & {
  /** Only when asked for. */
  members?: ProjectLead[];
};

export type ProjectPage =
  | {
      status: "ok";
      items: OverviewProject[];
      /** Where the next page starts; null on the last page. */
      next: ProjectPageCursor | null;
    }
  | { status: "not_found" | "invalid_cursor" }
  | InvalidFieldValue;

async function start(
  client: PoolClient,
  workspaceId: string,
): Promise<boolean> {
  if (!UUID.test(workspaceId)) return false;
  // As for the tasks of a workspace: the progress is counted over all of them.
  const result = await client.query<{ allowed: boolean }>(
    "SELECT app.is_workspace_member($1) AS allowed, set_config('work_mem', '64MB', true)",
    [workspaceId],
  );
  return result.rows[0]!.allowed;
}

/** FROM and WHERE of the matching projects p. The list and its counts share it. */
async function matchingSql(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  filter: ProjectFilter,
  parameter: Parameter,
) {
  const checked = await checkFieldFilter(
    client,
    { workspaceId, target: "project" },
    filter.customFields ?? {},
  );
  if (checked.status === "invalid") return checked;

  const account = (id: string | null) => (id === "me" ? actor.accountId : id);
  const ids = (values: (string | null)[]) =>
    `${parameter(values.filter((id) => id !== null).map(account))}::uuid[]`;
  const anyOrNone = (column: string, accepted?: (string | null)[]) =>
    accepted
      ? `AND (${column} = ANY (${ids(accepted)})${accepted.includes(null) ? ` OR ${column} IS NULL` : ""})`
      : "";
  const { member, responsibleGroup, targetDate, archive } = filter;

  let target = "";
  if (targetDate === "none") target = "AND p.target_date IS NULL";
  else if (targetDate === "overdue") {
    target = "AND p.target_date < (now() AT TIME ZONE 'UTC')::date";
  } else if (targetDate) {
    target = `AND p.target_date <= ${parameter(targetDate.until)}::date`;
  }

  let members = "";
  if (member) {
    const wanted = ids(member);
    members = `AND p.id IN (
        SELECT m.place_id FROM place_member m WHERE m.user_id = ANY (${wanted})
        UNION SELECT pg.place_id FROM account_group_member gm
                JOIN place_group pg ON pg.group_id = gm.group_id
               WHERE gm.user_id = ANY (${wanted})
        UNION SELECT pl.id FROM place pl
               WHERE pl.area_id IS NOT NULL AND app.area_owner(pl.id) = ANY (${wanted}))`;
  }

  const { personalAreaId = [null] } = filter;
  let areas = "";
  if (personalAreaId !== "any") {
    const personal = "SELECT pl.id FROM place pl WHERE pl.area_id";
    areas = `AND (p.id IN (${personal} = ANY (${ids(personalAreaId)}))
          ${personalAreaId.includes(null) ? `OR p.id NOT IN (${personal} IS NOT NULL)` : ""})`;
  }

  let responsible = "";
  if (responsibleGroup) {
    const own = "FROM place_group pg WHERE pg.responsible";
    responsible = `AND (p.id IN (SELECT pg.place_id ${own} AND pg.group_id = ANY (${ids(responsibleGroup)}))
          ${responsibleGroup.includes(null) ? `OR NOT EXISTS (SELECT 1 ${own} AND pg.place_id = p.id)` : ""})`;
  }

  return {
    status: "ok" as const,
    sql: (workspace: string, join = "") => `FROM project p ${join}
        WHERE p.workspace_id = ${workspace}
          ${anyOrNone("p.status_id", filter.status)}
          ${anyOrNone("p.lead_id", filter.lead)}
          ${members}
          ${areas}
          ${responsible}
          ${target}
          ${archive === "active" ? "AND p.archived_at IS NULL" : ""}
          ${archive === "archived" ? "AND p.archived_at IS NOT NULL" : ""}
          ${filter.editable ? "AND p.id IN (SELECT app.places_with_permission('project.edit'))" : ""}
          ${checked.filters
            .map(
              (entry) =>
                `AND ${fieldFilterSql(entry, "p.id", parameter, { owner: "project_id" })}`,
            )
            .join(" ")}`,
  };
}

/**
 * done, total and the share of done tasks of each project of the workspace that has any, as
 * withProgress counts them but for all at once: under the policy of the tasks every one of them
 * would ask for its own visibility.
 */
const progressJoin = (workspace: string) => `LEFT JOIN (
    SELECT tp.project_id,
           count(*)::integer AS total,
           (count(*) FILTER (WHERE s.category = 'done'))::integer AS done,
           (count(*) FILTER (WHERE s.category = 'done'))::numeric / count(*) AS share
      FROM visible_task t
      JOIN task_project tp ON tp.task_id = t.id
      JOIN task_status s ON s.id = t.status_id
     WHERE t.workspace_id = ${workspace} AND s.category <> 'discarded'
     GROUP BY tp.project_id) progress ON progress.project_id = p.id`;

type Order = {
  key: string;
  type: "text" | "bigint" | "numeric" | "double precision";
  /** Whether projects can be without a key. They come last in both directions. */
  nullable: boolean;
  join?: string;
};

async function orderOf(
  client: PoolClient,
  workspaceId: string,
  workspace: string,
  sort: ProjectOrder,
  parameter: Parameter,
): Promise<Order | null> {
  if (typeof sort === "object") {
    const order = await projectFieldSort(
      client,
      workspaceId,
      sort.fieldId,
      "p.id",
      parameter,
    );
    return order && { ...order, nullable: true };
  }
  switch (sort) {
    case "name":
      return {
        key: `left(lower(p.name), ${KEY_LENGTH})`,
        type: "text",
        nullable: false,
      };
    case "status":
      return {
        key: "(SELECT s.position FROM project_status s WHERE s.id = p.status_id)",
        type: "numeric",
        nullable: true,
      };
    case "lead":
      return {
        key: `(SELECT left(lower(u.name), ${KEY_LENGTH}) FROM auth_user u WHERE u.id = p.lead_id)`,
        type: "text",
        nullable: true,
      };
    case "targetDate":
      return {
        key: "(p.target_date - DATE '1970-01-01')::bigint",
        type: "bigint",
        nullable: true,
      };
    case "progress":
      return {
        key: "progress.share",
        type: "numeric",
        nullable: true,
        join: progressJoin(workspace),
      };
  }
}

const GROUP_SQL: Record<Extract<ProjectGrouping, string>, string> = {
  status: "p.status_id",
  lead: "p.lead_id",
  responsibleGroup:
    "(SELECT pg.group_id FROM place_group pg WHERE pg.place_id = p.id AND pg.responsible)",
};

const unknownSort = (workspaceId: string): InvalidFieldValue => ({
  status: "invalid",
  field: "sort",
  message: notInScope({ workspaceId, target: "project" }),
});

/** The expression over p that a grouping goes by; null when there is no such field. */
const groupOf = (
  client: PoolClient,
  workspaceId: string,
  groupBy: ProjectGrouping,
  parameter: Parameter,
) =>
  typeof groupBy === "object"
    ? projectFieldGroup(client, workspaceId, groupBy.fieldId, "p.id", parameter)
    : Promise.resolve(GROUP_SQL[groupBy]);

const UNKNOWN_GROUPING: InvalidFieldValue = {
  status: "invalid",
  field: "groupBy",
  message:
    "Not a single_select, person or checkbox field of a project the account sees.",
};

/** The members of each project, own or through a group, by name. */
async function membersOf(
  client: PoolClient,
  projectIds: string[],
): Promise<Map<string, ProjectLead[]>> {
  const result = await client.query<ProjectLead & { projectId: string }>(
    `SELECT m.place_id AS "projectId", u.id, u.name
       FROM (SELECT place_id, user_id FROM place_member WHERE place_id = ANY ($1::uuid[])
             UNION SELECT pg.place_id, gm.user_id FROM place_group pg
                     JOIN account_group_member gm ON gm.group_id = pg.group_id
                    WHERE pg.place_id = ANY ($1::uuid[])
             UNION SELECT pl.id, app.area_owner(pl.id) FROM place pl
                    WHERE pl.id = ANY ($1::uuid[]) AND pl.area_id IS NOT NULL) m
       JOIN auth_user u ON u.id = m.user_id AND NOT u.is_agent
      ORDER BY lower(u.name), u.id`,
    [projectIds],
  );
  const members = new Map<string, ProjectLead[]>();
  for (const { projectId, id, name } of result.rows) {
    const list = members.get(projectId) ?? [];
    list.push({ id, name });
    members.set(projectId, list);
  }
  return members;
}

/**
 * One page of the projects of a workspace that the actor sees, by default all of them by name.
 * not_found when the actor is no member of the workspace or its token does not reach it. A change
 * of the order needs a new start without after.
 */
export function listProjectsPage(
  actor: Actor,
  workspaceId: string,
  input: {
    limit: number;
    after: ProjectPageCursor | null;
    filter?: ProjectFilter;
    sort?: ProjectOrder;
    descending?: boolean;
    /** Whether to tell who the members are. */
    members?: boolean;
  },
): Promise<ProjectPage> {
  return withActingAccount<ProjectPage>(actor, async (client) => {
    if (!(await start(client, workspaceId))) return { status: "not_found" };
    const { after, descending = false, filter = {}, sort = "name" } = input;
    const values: unknown[] = [];
    const parameter: Parameter = (value) => `$${values.push(value)}`;
    const matching = await matchingSql(
      client,
      actor,
      workspaceId,
      filter,
      parameter,
    );
    if (matching.status === "invalid") return matching;
    const workspace = parameter(workspaceId);
    const order = await orderOf(
      client,
      workspaceId,
      workspace,
      sort,
      parameter,
    );
    if (!order) return unknownSort(workspaceId);

    const compare = descending ? "<" : ">";
    let behind = "";
    if (after) {
      const { key, id } = after;
      if (key === null ? !order.nullable : !isSortKey(order.type, key)) {
        return { status: "invalid_cursor" };
      }
      const lastId = `${parameter(id)}::uuid`;
      behind =
        key === null
          ? `WHERE k.key IS NULL AND k.id ${compare} ${lastId}`
          : `WHERE ${order.nullable ? "k.key IS NULL OR " : ""}
              (k.key, k.id) ${compare} (${parameter(key)}::${order.type}, ${lastId})`;
    }
    const direction = descending ? "DESC" : "ASC";
    // One extra row tells whether another page follows.
    const { rows } = await client.query<{ id: string; key: string | null }>(
      `SELECT k.id, k.key::text AS key
         FROM (SELECT p.id, ${order.key} AS key ${matching.sql(workspace, order.join)}) k
        ${behind}
        ORDER BY k.key ${direction} NULLS LAST, k.id ${direction}
        LIMIT ${parameter(input.limit + 1)}`,
      values,
    );
    const page = rows.slice(0, input.limit);
    const ids = page.map(({ id }) => id);
    const selected = await client.query<Project>(
      `SELECT ${PROJECT_COLUMNS}
         FROM project p
        WHERE p.id = ANY ($1::uuid[])
        ORDER BY array_position($1::uuid[], p.id)`,
      [ids],
    );
    const projects = await withProgress(client, selected.rows);
    const members = input.members ? await membersOf(client, ids) : null;
    const last = page.at(-1);
    return {
      status: "ok",
      items: members
        ? projects.map((p) => ({ ...p, members: members.get(p.id) ?? [] }))
        : projects,
      next:
        last && rows.length > input.limit
          ? { key: last.key, id: last.id }
          : null,
    };
  });
}

export type ProjectGroup = {
  /** Id or checkbox state; null for the projects without a value. */
  value: string | boolean | null;
  count: number;
};

export type CountProjectGroupsResult =
  | { status: "ok"; groups: ProjectGroup[] }
  | { status: "not_found" }
  | InvalidFieldValue;

/** How many projects of listProjectsPage with the same filter fall into each group, empty ones left out. */
export function countProjectGroups(
  actor: Actor,
  workspaceId: string,
  input: { filter: ProjectFilter; groupBy: ProjectGrouping },
): Promise<CountProjectGroupsResult> {
  return withActingAccount<CountProjectGroupsResult>(actor, async (client) => {
    if (!(await start(client, workspaceId))) return { status: "not_found" };
    const values: unknown[] = [];
    const parameter: Parameter = (value) => `$${values.push(value)}`;
    const matching = await matchingSql(
      client,
      actor,
      workspaceId,
      input.filter,
      parameter,
    );
    if (matching.status === "invalid") return matching;
    const { groupBy } = input;
    const group = await groupOf(client, workspaceId, groupBy, parameter);
    if (!group) return UNKNOWN_GROUPING;
    const result = await client.query<ProjectGroup>(
      `SELECT to_jsonb(g.value) AS value, count(*)::integer AS count
         FROM (SELECT ${group} AS value ${matching.sql(parameter(workspaceId))}) g
        GROUP BY g.value
        ORDER BY g.value NULLS LAST`,
      values,
    );
    return { status: "ok", groups: result.rows };
  });
}

export type ListProjectGroupsResult =
  | {
      status: "ok";
      /** Only those with projects, in no particular order of the groups. */
      groups: (ProjectGroup & { items: OverviewProject[] })[];
    }
  | { status: "not_found" }
  | InvalidFieldValue;

/**
 * The groups of countProjectGroups, each with its first projects in the order of listProjectsPage,
 * read at once. Without groupBy all are one group with the value null.
 */
export function listProjectGroups(
  actor: Actor,
  workspaceId: string,
  input: {
    filter?: ProjectFilter;
    sort?: ProjectOrder;
    descending?: boolean;
    groupBy: ProjectGrouping | null;
    /** At most so many projects of each group. */
    perGroup: number;
    /** With many groups each gets its share of these, at least one project. */
    rows: number;
    /** Further projects by group, keyed by String(value). */
    more?: Record<string, number>;
    /** Puts those without a target date behind all others of their group, however these are sorted. */
    datedFirst?: boolean;
    /** Whether to tell who the members are. */
    members?: boolean;
  },
): Promise<ListProjectGroupsResult> {
  return withActingAccount<ListProjectGroupsResult>(actor, async (client) => {
    if (!(await start(client, workspaceId))) return { status: "not_found" };
    const { descending = false, filter = {}, sort = "name", groupBy } = input;
    const undated = input.datedFirst ? "p.target_date IS NULL" : "false";
    const values: unknown[] = [];
    const parameter: Parameter = (value) => `$${values.push(value)}`;
    const matching = await matchingSql(
      client,
      actor,
      workspaceId,
      filter,
      parameter,
    );
    if (matching.status === "invalid") return matching;
    const workspace = parameter(workspaceId);
    const order = await orderOf(
      client,
      workspaceId,
      workspace,
      sort,
      parameter,
    );
    if (!order) return unknownSort(workspaceId);
    const group =
      groupBy === null
        ? "NULL::text"
        : await groupOf(client, workspaceId, groupBy, parameter);
    if (!group) return UNKNOWN_GROUPING;

    // For the few projects of a single group withProgress is faster than counting all at once.
    const countAll = groupBy !== null || sort === "progress";
    const direction = descending ? "DESC" : "ASC";
    const { rows } = await client.query<{
      id: string;
      value: ProjectGroup["value"];
      count: number;
      done: number;
      total: number;
    }>(
      `SELECT s.id, to_jsonb(s.value) AS value, s.count, s.done, s.total
         FROM (SELECT r.*, count(*) FILTER (WHERE r.n = 1) OVER () AS groups
                 FROM (SELECT k.id, k.value, k.done, k.total,
                              count(*) OVER (PARTITION BY k.value)::integer AS count,
                              row_number() OVER (PARTITION BY k.value
                                ORDER BY k.undated, k.key ${direction} NULLS LAST, k.id ${direction}) AS n
                         FROM (SELECT p.id, ${group} AS value, ${order.key} AS key, ${undated} AS undated,
                                      ${countAll ? "COALESCE(progress.done, 0)" : "0"} AS done,
                                      ${countAll ? "COALESCE(progress.total, 0)" : "0"} AS total
                                 ${matching.sql(workspace, countAll ? progressJoin(workspace) : "")}) k) r) s
        WHERE s.n <= LEAST(${parameter(input.perGroup)}::bigint,
                           GREATEST(${parameter(input.rows)}::bigint / s.groups, 1))
                     + COALESCE((${parameter(JSON.stringify(input.more ?? {}))}::jsonb
                                   ->> COALESCE(s.value::text, 'null'))::bigint, 0)
        ORDER BY s.value, s.n`,
      values,
    );

    const ids = rows.map(({ id }) => id);
    const selected = await client.query<Project>(
      `SELECT ${PROJECT_COLUMNS}
         FROM project p
        WHERE p.id = ANY ($1::uuid[])`,
      [ids],
    );
    const projects = new Map(
      (countAll
        ? selected.rows
        : await withProgress(client, selected.rows)
      ).map((p) => [p.id, p]),
    );
    const members = input.members ? await membersOf(client, ids) : null;
    const groups = new Map<
      ProjectGroup["value"],
      ProjectGroup & { items: OverviewProject[] }
    >();
    for (const { id, value, count, done, total } of rows) {
      const found = groups.get(value) ?? { value, count, items: [] };
      groups.set(value, found);
      found.items.push({
        ...projects.get(id)!,
        ...(countAll && { progress: { done, total } }),
        ...(members && { members: members.get(id) ?? [] }),
      });
    }
    return { status: "ok", groups: [...groups.values()] };
  });
}

export type ProjectMilestone = {
  projectId: string;
  title: string;
  /** YYYY-MM-DD, in the time zone asked for. */
  day: string;
};

/** The milestones of these projects that the actor sees and that have a deadline, at most so many of each. */
export function listProjectMilestones(
  actor: Actor,
  projectIds: string[],
  { timeZone, perProject }: { timeZone: string; perProject: number },
): Promise<ProjectMilestone[]> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<ProjectMilestone>(
      `SELECT m."projectId", m.title, m.day::text AS day
         FROM (SELECT x.*, row_number() OVER (PARTITION BY x."projectId" ORDER BY x.day, x.id) AS n
                 FROM (SELECT tp.project_id AS "projectId", t.id, t.title,
                              COALESCE(t.deadline_date, (t.deadline_at AT TIME ZONE $2)::date) AS day
                         FROM task_project tp
                         JOIN task t ON t.id = tp.task_id
                        WHERE tp.project_id = ANY ($1::uuid[]) AND t.milestone
                          AND t.deleted_at IS NULL) x
                WHERE x.day IS NOT NULL) m
        WHERE m.n <= $3
        ORDER BY m."projectId", m.day, m.id`,
      [projectIds, timeZone, perProject],
    );
    return rows;
  });
}
