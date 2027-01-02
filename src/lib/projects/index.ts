import { randomUUID } from "node:crypto";
import type { Actor } from "@/lib/auth/actor";
import type { PoolClient } from "pg";
import { refuseForNewProject } from "@/lib/catalogs/lists";
import type { ListedCatalog } from "@/lib/catalogs/rules";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import {
  checkFieldValues,
  fieldValuesSql,
  writeFieldValues,
  type FieldValues,
  type InvalidFieldValue,
} from "@/lib/fields";
import {
  addNewResponsibleGroup,
  checkResponsibleGroup,
  lockNewResponsibleGroup,
  lockResponsibleGroup,
  responsibleGroupSql,
  setResponsibleGroup,
  type NewResponsibleGroup,
  type NewResponsibleGroupRefusal,
  type ResponsibleGroup,
  type ResponsibleGroupRefusal,
} from "@/lib/groups";
import {
  clientHasProjectPermission,
  clientHasWorkspacePermission,
} from "@/lib/permissions";
import {
  addFirstManager,
  isLastManagerError,
  strongestRoleSql,
} from "@/lib/places";
import { clearSymbolColor } from "@/lib/symbols/project-color";
import { recordChange } from "@/lib/sync";
import { normalizeProjectCode } from "./code";
import {
  checkDetails,
  type ProjectDetail,
  type ProjectDetails,
  type ProjectDetailsChange,
} from "./details";
import type { ProjectHistoryAccess } from "./history-access";
import { normalizeProjectName } from "./name";
import type { ProjectSharing } from "./sharing";

export * from "./code";
export * from "./details";
export * from "./export";
export * from "./handover";
export * from "./history-access";
export * from "./members";
export * from "./overview";
export * from "./overview-choices";
export * from "./overview-rules";
export * from "./own";
export * from "./sharing";
export { normalizeProjectName, PROJECT_NAME_MAX_LENGTH } from "./name";

export const PRODUCT_NAME = "Qatlas One";

/**
 * Project operations. They take the Actor and reach project tables only through
 * withActingAccount, so row level security applies: a project is visible only to its members, own
 * or through a group (who are also members of the workspace), and to the owners of the workspace. No query here narrows
 * that to memberships. Each operation additionally checks its permission
 * inside its transaction. No operation asks for a role name.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ProjectLead = { id: string; name: string };

/** Tasks of the project that the actor sees, discarded and deleted ones aside. */
export type ProjectProgress = { done: number; total: number };

export type Project = ProjectDetails & {
  /** The lead by name. Gives no rights. */
  lead: ProjectLead | null;
  progress: ProjectProgress;
  id: string;
  workspaceId: string;
  /** The personal area it lies in until it is handed over. Null for a project of the team. */
  personalAreaId: string | null;
  name: string;
  /** Starts the short ids of its tasks, like WEB in WEB-12. */
  code: string;
  /** Whether the pages leave out the short ids of its tasks. */
  hidesShortIds: boolean;
  archived: boolean;
  /** Values of the fields of the project itself, not of its tasks. */
  customFields: FieldValues;
  /** Who shares its tasks with other projects. Null unless the actor manages the project. */
  sharing: ProjectSharing | null;
  /** Who sees history and earlier versions. Null unless the actor manages the project. */
  historyAccess: ProjectHistoryAccess | null;
  /** One of the groups with a role in it, whose leads manage it. */
  responsibleGroup: ResponsibleGroup | null;
  /** Of what agents are told for work in it, see src/lib/instructions. Null without a text. */
  instructionsVersion: number | null;
  version: number;
  /** The strongest role the actor holds in it, own or through a group. Null for an owner of the workspace without any. */
  roleName: string | null;
};

export type CreateProjectResult =
  | { status: "created"; project: Project }
  /** No member of the workspace. */
  | { status: "not_found" }
  | { status: "forbidden" | "invalid_name" | NewResponsibleGroupRefusal }
  | InvalidNewLists;

/** The lists that a new project begins with. Of a catalog that is not named it is the default one of the workspace. */
export type NewProjectLists = Partial<Record<ListedCatalog, string>>;
/** One of them is no list of the workspace. */
export type InvalidNewLists = {
  status: "invalid_list";
  catalog: ListedCatalog;
};

/**
 * Creates a project in the workspace and makes the actor its manager, and with a group of the actor
 * that one responsible, which a token may not do. Needs projects.create in the workspace. The row is
 * inserted without RETURNING under an id made here: it does not pass the SELECT policy before the
 * first membership exists, which follows in the same transaction.
 */
export async function createProject(
  actor: Actor,
  workspaceId: string,
  rawName: string,
  responsibleGroup: NewResponsibleGroup | null = null,
  /** When others name it already. Never one that a client chose. */
  id: string = randomUUID(),
  lists: NewProjectLists = {},
): Promise<CreateProjectResult> {
  const name = normalizeProjectName(rawName);
  if (!name) return { status: "invalid_name" };
  if (!UUID.test(workspaceId)) return { status: "not_found" };

  return withActingAccount<CreateProjectResult>(actor, async (client) => {
    const member = await client.query<{ allowed: boolean }>(
      "SELECT app.is_workspace_member($1) AS allowed",
      [workspaceId],
    );
    if (!member.rows[0]!.allowed) return { status: "not_found" };
    if (
      !(await clientHasWorkspacePermission(
        client,
        workspaceId,
        "projects.create",
      )) ||
      (responsibleGroup && actor.tokenId !== undefined)
    ) {
      return { status: "forbidden" };
    }
    const refused =
      responsibleGroup &&
      (await lockNewResponsibleGroup(client, workspaceId, responsibleGroup));
    if (refused) return { status: refused };
    const catalog = await refuseForNewProject(client, workspaceId, lists);
    if (catalog) return { status: "invalid_list", catalog };
    // The database fills in the lists that are not named.
    await client.query(
      `INSERT INTO project (id, workspace_id, name, status_list_id, type_list_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        ...[id, workspaceId, name],
        ...[lists.statuses ?? null, lists["task-types"] ?? null],
      ],
    );
    await addFirstManager(client, "project", { id, workspaceId }, actor);
    if (responsibleGroup) {
      await addNewResponsibleGroup(client, id, responsibleGroup);
    }
    const project = (await selectProject(client, id))!;
    await recordProject(client, project);
    return { status: "created", project };
  });
}

/** SQL after "p.": it lies in no personal area. */
export const IS_TEAM_PROJECT =
  "id NOT IN (SELECT pl.id FROM place pl WHERE pl.area_id IS NOT NULL)";

export function recordProject(
  client: PoolClient,
  project: Pick<Project, "id" | "workspaceId" | "version">,
): Promise<void> {
  return recordChange(client, {
    workspaceId: project.workspaceId,
    projectId: project.id,
    objectType: "project",
    objectId: project.id,
    kind: "upsert",
    version: project.version,
  });
}

export const PROJECT_COLUMNS = `p.id, p.workspace_id AS "workspaceId", p.name,
       p.code, p.hides_short_ids AS "hidesShortIds",
       (SELECT pl.area_id FROM place pl WHERE pl.id = p.id) AS "personalAreaId",
       p.archived_at IS NOT NULL AS archived, p.version,
       CASE WHEN app.has_project_permission(p.id, 'project.manage') THEN p.sharing END AS sharing,
       CASE WHEN app.has_project_permission(p.id, 'project.manage') THEN p.history_access END AS "historyAccess",
       ${fieldValuesSql("project_id", "p.id")} AS "customFields",
       ${responsibleGroupSql("p.id")} AS "responsibleGroup",
       (SELECT s.name FROM (${strongestRoleSql("p.id", "app.acting_account()")}) s) AS "roleName",
       p.status_id AS "statusId", p.lead_id AS "leadId",
       (SELECT json_build_object('id', u.id, 'name', u.name)
          FROM auth_user u WHERE u.id = p.lead_id) AS lead,
       p.start_date::text AS "startDate", p.target_date::text AS "targetDate",
       p.color, p.description, p.web_links AS "webLinks",
       (SELECT i.version FROM instructions i WHERE i.id = p.id AND i.text <> '') AS "instructionsVersion"`;

/** Adds the progress, counted once for all of them. Row level security decides which tasks count. */
export async function withProgress<T extends { id: string }>(
  client: PoolClient,
  projects: T[],
): Promise<(T & { progress: ProjectProgress })[]> {
  const result = projects.length
    ? await client.query<ProjectProgress & { id: string }>(
        `SELECT tp.project_id AS id, count(*)::integer AS total,
                (count(*) FILTER (WHERE s.category = 'done'))::integer AS done
           FROM task_project tp
           JOIN task t ON t.id = tp.task_id
           JOIN task_status s ON s.id = t.status_id
          WHERE tp.project_id = ANY ($1::uuid[])
            AND t.deleted_at IS NULL AND s.category <> 'discarded'
          GROUP BY tp.project_id`,
        [projects.map(({ id }) => id)],
      )
    : { rows: [] };
  const counted = new Map(
    result.rows.map(({ id, done, total }) => [id, { done, total }]),
  );
  return projects.map((project) => ({
    ...project,
    progress: counted.get(project.id) ?? { done: 0, total: 0 },
  }));
}

/**
 * The projects of a workspace that the actor sees (archived ones included, flagged): its own, for
 * an owner all. Empty for an account without membership in the workspace.
 */
export function listProjects(
  actor: Actor,
  workspaceId: string,
): Promise<Project[]> {
  if (!UUID.test(workspaceId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const result = await client.query<Project>(
      `SELECT ${PROJECT_COLUMNS}
         FROM project p
        WHERE p.workspace_id = $1
        ORDER BY (p.archived_at IS NOT NULL), lower(p.name), p.id`,
      [workspaceId],
    );
    return withProgress(client, result.rows);
  });
}

async function selectProject(
  client: PoolClient,
  projectId: string,
): Promise<Project | null> {
  const result = await client.query<Project>(
    `SELECT ${PROJECT_COLUMNS}
       FROM project p
      WHERE p.id = $1`,
    [projectId],
  );
  return (await withProgress(client, result.rows))[0] ?? null;
}

/** One project by id; null when it does not exist for the actor. */
export function getProject(
  actor: Actor,
  projectId: string,
): Promise<Project | null> {
  if (!UUID.test(projectId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) => selectProject(client, projectId));
}

export type ProjectChange = ProjectDetailsChange & {
  /** The version the change is based on. */
  version: number;
  name?: string;
  /** The former one stays reserved for the project and goes on leading to its tasks. */
  code?: string;
  hidesShortIds?: boolean;
  /** Archiving an archived project keeps its first archive time. */
  archived?: true;
  sharing?: ProjectSharing;
  historyAccess?: ProjectHistoryAccess;
  /** One of the groups with a role in it, null for none. Not for a token. */
  responsibleGroupId?: string | null;
  /** New values by field id, null empties a field. */
  customFields?: Record<string, unknown>;
};

export type ChangeProjectResult =
  | { status: "changed"; project: Project }
  | {
      status:
        | "not_found"
        | "forbidden"
        | "invalid_name"
        | "invalid_code"
        /** Another project has it or had it, which may be one that the actor does not see. */
        | "code_unavailable"
        /** No active project status of the workspace, and not the one it has. */
        | "invalid_status"
        /** No member of the project. */
        | "invalid_lead"
        /** The target date lies before the start date. */
        | "invalid_period"
        | ResponsibleGroupRefusal
        /** Without the leads of the former group nobody else would manage it. */
        | "last_manager";
    }
  | { status: "invalid_detail"; field: ProjectDetail }
  | InvalidFieldValue
  | VersionConflict;

const DETAIL_COLUMNS: Record<ProjectDetail, string> = {
  statusId: "status_id",
  leadId: "lead_id",
  startDate: "start_date",
  targetDate: "target_date",
  color: "color",
  description: "description",
  webLinks: "web_links",
};
const DETAILS = Object.keys(DETAIL_COLUMNS) as ProjectDetail[];

/**
 * Renames, archives, sets the code and whether short ids are shown, who shares the tasks, who sees the
 * history, the responsible group, the details and the values of the fields of the project itself.
 * Values alone need project.edit, everything else project.manage, which is "structure and members".
 * To an account that is no member the project does not exist.
 */
export async function changeProject(
  actor: Actor,
  projectId: string,
  change: ProjectChange,
): Promise<ChangeProjectResult> {
  const name =
    change.name === undefined ? undefined : normalizeProjectName(change.name);
  if (name === null) return { status: "invalid_name" };
  const code =
    change.code === undefined ? undefined : normalizeProjectCode(change.code);
  if (code === null) return { status: "invalid_code" };
  if (!UUID.test(projectId)) return { status: "not_found" };
  const checked = checkDetails(change);
  if ("invalid" in checked) {
    return { status: "invalid_detail", field: checked.invalid };
  }
  const details = DETAILS.filter((key) => checked.change[key] !== undefined);
  const { statusId, leadId } = change;
  if (statusId && !UUID.test(statusId)) return { status: "invalid_status" };
  if (leadId && !UUID.test(leadId)) return { status: "invalid_lead" };
  const valuesOnly =
    change.customFields !== undefined &&
    name === undefined &&
    code === undefined &&
    change.hidesShortIds === undefined &&
    change.archived === undefined &&
    change.sharing === undefined &&
    change.historyAccess === undefined &&
    change.responsibleGroupId === undefined &&
    details.length === 0;
  const { responsibleGroupId } = change;
  return withActingAccount<ChangeProjectResult>(actor, async (client) => {
    if (
      !(await clientHasProjectPermission(client, projectId, "project.view"))
    ) {
      return { status: "not_found" as const };
    }
    if (responsibleGroupId !== undefined) {
      if (actor.tokenId !== undefined) return { status: "forbidden" };
      await lockResponsibleGroup(client, projectId, responsibleGroupId);
    }
    if (
      !(await clientHasProjectPermission(
        client,
        projectId,
        valuesOnly ? "project.edit" : "project.manage",
      ))
    ) {
      return { status: "forbidden" as const };
    }
    // Before the row of the project: whoever ends the membership holds it and then takes the row.
    if (leadId) {
      await client.query("SELECT app.lock_assignee($1)", [leadId]);
    }
    const conflict = await lockVersion(
      client,
      "project",
      projectId,
      change.version,
    );
    if (conflict) return conflict;
    const before = (await selectProject(client, projectId))!;
    const fields = await checkFieldValues(client, {
      workspaceId: before.workspaceId,
      projectIds: [projectId],
      target: "project",
      values: change.customFields,
      current: before.customFields,
    });
    if (fields.status === "invalid") return fields;
    const responsible =
      responsibleGroupId === undefined
        ? "same"
        : await checkResponsibleGroup(client, projectId, responsibleGroupId);
    if (responsible !== "same" && responsible !== "change") {
      return { status: responsible };
    }
    if (statusId && statusId !== before.statusId) {
      const status = await client.query(
        `SELECT 1 FROM project_status WHERE id = $1 AND workspace_id = $2 AND active`,
        [statusId, before.workspaceId],
      );
      if (status.rows.length === 0)
        return { status: "invalid_status" as const };
    }
    if (leadId && leadId !== before.leadId) {
      const member = await client.query(
        "SELECT 1 FROM app.project_member_accounts($1) AS a (id) WHERE a.id = $2",
        [projectId, leadId],
      );
      if (member.rows.length === 0) return { status: "invalid_lead" as const };
    }
    const start =
      change.startDate === undefined ? before.startDate : change.startDate;
    const target =
      change.targetDate === undefined ? before.targetDate : change.targetDate;
    if (start && target && target < start) {
      return { status: "invalid_period" as const };
    }
    // The last refusal: a code that is reserved stays reserved.
    if (code !== undefined && code !== before.code) {
      const { rows } = await client.query<{ reserved: boolean }>(
        "SELECT app.reserve_project_code($1, $2) AS reserved",
        [projectId, code],
      );
      if (!rows[0]!.reserved) return { status: "code_unavailable" as const };
    }
    await writeFieldValues(
      client,
      before.workspaceId,
      { column: "project_id", id: projectId },
      fields.changes,
    );
    if (!valuesOnly) {
      await client.query(
        `UPDATE project
            SET name = COALESCE($2::text, name),
                archived_at = CASE WHEN $3::boolean THEN COALESCE(archived_at, now())
                                   ELSE archived_at END,
                version = version + $4::integer,
                sharing = COALESCE($5::text, sharing),
                history_access = COALESCE($6::text, history_access),
                code = COALESCE($7::text, code),
                hides_short_ids = COALESCE($8::boolean, hides_short_ids)${details
                  .map((key, i) => `, ${DETAIL_COLUMNS[key]} = $${i + 9}`)
                  .join("")}
          WHERE id = $1`,
        [
          projectId,
          name ?? null,
          change.archived ?? false,
          // Values and the responsible group are part of the project. This only wakes the trigger,
          // which sets the version.
          fields.changes.length > 0 || responsible === "change" ? 1 : 0,
          change.sharing ?? null,
          change.historyAccess ?? null,
          code ?? null,
          change.hidesShortIds ?? null,
          ...details.map((key) =>
            key === "webLinks"
              ? JSON.stringify(checked.change.webLinks)
              : checked.change[key],
          ),
        ],
      );
      if (responsibleGroupId !== undefined && responsible === "change") {
        await setResponsibleGroup(client, projectId, responsibleGroupId);
      }
      const { color } = checked.change;
      if (color !== undefined && color !== before.color) {
        await clearSymbolColor(client, before);
      }
    } else if (fields.changes.length > 0) {
      // The policies let nobody without project.manage update the row itself.
      await client.query("SELECT app.count_project_version($1)", [projectId]);
    }
    const project = await selectProject(client, projectId);
    await recordProject(client, project!);
    return { status: "changed" as const, project: project! };
  }).catch((error: unknown) => {
    if (isLastManagerError(error)) return { status: "last_manager" as const };
    throw error;
  });
}

export type WorkspaceProjects = {
  workspaceName: string;
  /** `canManage`: whether the account may rename and archive it. */
  projects: (Pick<
    Project,
    "id" | "name" | "code" | "hidesShortIds" | "archived" | "version"
  > & {
    canManage: boolean;
    canEdit: boolean;
  })[];
  canCreate: boolean;
};

/**
 * What the project list page of a workspace shows: the projects of the team that the actor sees and
 * whether they may create one. Those in personal areas are listed there, see own.ts. Null when the actor is no member of the workspace (the page then does not exist).
 */
export function getWorkspaceProjects(
  actor: Actor,
  workspaceId: string,
): Promise<WorkspaceProjects | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const workspace = await client.query<{ name: string }>(
      `SELECT w.name FROM workspace w
        WHERE w.id = $1 AND EXISTS (SELECT 1 FROM workspace_member m
                                     WHERE m.workspace_id = w.id AND m.user_id = $2)
          AND NOT app.is_workspace_deleted(w.id)`,
      [workspaceId, actor.accountId],
    );
    if (!workspace.rows[0]) return null;
    const projects = await client.query<WorkspaceProjects["projects"][number]>(
      // Read on every page for all projects, so without what is asked for each of them.
      `SELECT p.id, p.name, p.code, p.hides_short_ids AS "hidesShortIds", p.version,
              p.archived_at IS NOT NULL AS archived,
              p.id IN (SELECT app.places_with_permission('project.manage')) AS "canManage",
              p.archived_at IS NULL
                AND p.id IN (SELECT app.places_with_permission('project.edit')) AS "canEdit"
         FROM project p
        WHERE p.workspace_id = $1 AND p.${IS_TEAM_PROJECT}
        ORDER BY (p.archived_at IS NOT NULL), lower(p.name), p.id`,
      [workspaceId],
    );
    return {
      workspaceName: workspace.rows[0].name,
      projects: projects.rows,
      canCreate: await clientHasWorkspacePermission(
        client,
        workspaceId,
        "projects.create",
      ),
    };
  });
}
