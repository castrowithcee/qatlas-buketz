import { randomUUID } from "node:crypto";
import type { Actor } from "@/lib/auth/actor";
import { refuseForNewProject } from "@/lib/catalogs/lists";
import { withActingAccount } from "@/lib/db";
import {
  PROJECT_COLUMNS,
  recordProject,
  withProgress,
  type InvalidNewLists,
  type NewProjectLists,
  type Project,
  type ProjectLead,
} from "./index";
import { normalizeProjectName } from "./name";

/**
 * Own projects lie in the personal area of a member and can do whatever a project can.
 * Nobody else sees one without an invitation into it, not even an owner of the workspace. The owner of
 * the area manages it without a membership. While they may not have an area, it can only be read.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CreateOwnProjectResult =
  | { status: "created"; project: Project }
  /** No member of the workspace. */
  | { status: "not_found" }
  | { status: "forbidden" | "invalid_name" }
  | InvalidNewLists;

/**
 * Creates a project in the personal area of the actor, and the area with it when there is none. Needs
 * personal.use and not projects.create. Forbidden for a token that leaves personal areas out.
 */
export async function createOwnProject(
  actor: Actor,
  workspaceId: string,
  rawName: string,
  lists: NewProjectLists = {},
): Promise<CreateOwnProjectResult> {
  if (!UUID.test(workspaceId)) return { status: "not_found" };
  const id = randomUUID();
  return withActingAccount<CreateOwnProjectResult>(actor, async (client) => {
    const member = await client.query<{ allowed: boolean }>(
      "SELECT app.is_workspace_member($1) AS allowed",
      [workspaceId],
    );
    if (!member.rows[0]!.allowed) return { status: "not_found" };
    const name = normalizeProjectName(rawName);
    if (!name) return { status: "invalid_name" };
    const catalog = await refuseForNewProject(client, workspaceId, lists);
    if (catalog) return { status: "invalid_list", catalog };
    const created = await client.query<{ done: boolean }>(
      "SELECT app.create_own_project($1, $2, $3) AS done",
      [workspaceId, id, name],
    );
    if (!created.rows[0]!.done) return { status: "forbidden" };
    if (lists.statuses || lists["task-types"]) {
      // It begins with them, which is no change for the audit log.
      await client.query("SELECT set_config('app.is_consequence', 'on', true)");
      await client.query("SELECT app.use_entry_lists($1, $2, $3)", [
        ...[id, lists.statuses ?? null, lists["task-types"] ?? null],
      ]);
      await client.query("SELECT set_config('app.is_consequence', '', true)");
    }
    const { rows } = await client.query<Project>(
      `SELECT ${PROJECT_COLUMNS} FROM project p WHERE p.id = $1`,
      [id],
    );
    await recordProject(client, rows[0]!);
    const [project] = await withProgress(client, rows);
    return { status: "created", project: project! };
  });
}

export type OwnProject = Pick<
  Project,
  | "id"
  | "name"
  | "code"
  | "hidesShortIds"
  | "color"
  | "statusId"
  | "targetDate"
  | "archived"
  | "progress"
  | "version"
> & {
  personalAreaId: string;
  /** Whose project it is. Null when the account is gone. */
  owner: ProjectLead | null;
  canEdit: boolean;
  canManage: boolean;
};

export type OwnProjects = {
  /** In the area of the actor. */
  own: OwnProject[];
  /** Those the actor is invited to, of whoever owns them. */
  shared: OwnProject[];
  /** Whether the actor may create one, also without an area yet. */
  canCreate: boolean;
};

/** The projects in personal areas that the actor sees, by name, archived ones last. Null for whoever is no member. */
export function listOwnProjects(
  actor: Actor,
  workspaceId: string,
): Promise<OwnProjects | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const access = await client.query<{ member: boolean; canCreate: boolean }>(
      `SELECT app.is_workspace_member($1) AS member,
              app.may_create_own($1, 'project') AS "canCreate"`,
      [workspaceId],
    );
    const { member, canCreate } = access.rows[0]!;
    if (!member) return null;
    const { rows } = await client.query<Omit<OwnProject, "progress">>(
      `SELECT p.id, p.name, p.code, p.hides_short_ids AS "hidesShortIds", p.color, p.status_id AS "statusId", p.target_date::text AS "targetDate",
              p.archived_at IS NOT NULL AS archived, p.version, pl.area_id AS "personalAreaId",
              (SELECT json_build_object('id', u.id, 'name', u.name)
                 FROM auth_user u WHERE u.id = app.area_owner(p.id)) AS owner,
              p.id IN (SELECT app.places_with_permission('project.edit')) AS "canEdit",
              p.id IN (SELECT app.places_with_permission('project.manage')) AS "canManage"
         FROM project p JOIN place pl ON pl.id = p.id
        WHERE p.workspace_id = $1 AND pl.area_id IS NOT NULL
        ORDER BY (p.archived_at IS NOT NULL), lower(p.name), p.id`,
      [workspaceId],
    );
    const projects = await withProgress(client, rows);
    const isOwn = ({ owner }: OwnProject) => owner?.id === actor.accountId;
    return {
      own: projects.filter(isOwn),
      shared: projects.filter((project) => !isOwn(project)),
      canCreate,
    };
  });
}
