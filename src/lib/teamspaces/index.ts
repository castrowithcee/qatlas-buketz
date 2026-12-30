import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import {
  addNewResponsibleGroup,
  checkResponsibleGroup,
  isResponsibleSql,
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
  clientHasPlacePermission,
  clientHasWorkspacePermission,
} from "@/lib/permissions";
import {
  addFirstManager,
  isLastManagerError,
  strongestRoleSql,
} from "@/lib/places";
import { recordChange } from "@/lib/sync";
import { normalizeTeamspaceDescription, normalizeTeamspaceName } from "./rules";

export * from "./members";
export * from "./rules";

/**
 * Teamspaces: places for knowledge that belongs to no project. Who sees one is decided by row
 * level security alone, through the rights in the place. No query here narrows that to
 * memberships.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Teamspace = {
  id: string;
  workspaceId: string;
  name: string;
  /** Plain text, empty when there is none. */
  description: string;
  archived: boolean;
  /** One of the groups with a role in it, whose leads manage it. */
  responsibleGroup: ResponsibleGroup | null;
  version: number;
  /** The strongest role the actor holds in it, own or through a group. Null for one who sees it without any. */
  roleName: string | null;
  /** Never in an archived one. */
  canEdit: boolean;
};

const COLUMNS = `t.id, t.workspace_id AS "workspaceId", t.name, t.description,
       t.archived_at IS NOT NULL AS archived, t.version,
       ${responsibleGroupSql("t.id")} AS "responsibleGroup",
       t.archived_at IS NULL AND t.id IN (SELECT app.places_with_permission('project.edit')) AS "canEdit",
       (SELECT s.name FROM (${strongestRoleSql("t.id", "app.acting_account()")}) s) AS "roleName"`;

async function selectTeamspace(
  client: PoolClient,
  id: string,
): Promise<Teamspace | null> {
  const result = await client.query<Teamspace>(
    `SELECT ${COLUMNS} FROM teamspace t WHERE t.id = $1`,
    [id],
  );
  return result.rows[0] ?? null;
}

/** One teamspace, archived or not; null when it does not exist for the actor. */
export function getTeamspace(
  actor: Actor,
  teamspaceId: string,
): Promise<Teamspace | null> {
  if (!UUID.test(teamspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) =>
    selectTeamspace(client, teamspaceId),
  );
}

async function selectWorkspaceName(
  client: PoolClient,
  workspaceId: string,
): Promise<string | null> {
  // An instance admin reads every workspace row, hence the membership.
  const result = await client.query<{ name: string }>(
    "SELECT w.name FROM workspace w WHERE w.id = $1 AND app.is_workspace_member(w.id)",
    [workspaceId],
  );
  return result.rows[0]?.name ?? null;
}

/** Sort key of the last entry of a page: lower-cased name, then id. */
export type TeamspacePageCursor = { name: string; id: string };

async function selectTeamspaces(
  client: PoolClient,
  workspaceId: string,
  input: {
    archived: boolean;
    /** Null: all. */
    limit: number | null;
    after: TeamspacePageCursor | null;
    responsibleGroupId?: string;
  },
): Promise<{ teamspace: Teamspace; sortName: string }[]> {
  const { rows } = await client.query<Teamspace & { sortName: string }>(
    `SELECT ${COLUMNS}, lower(t.name) AS "sortName"
       FROM teamspace t
      WHERE t.workspace_id = $1 AND (t.archived_at IS NOT NULL) = $2::boolean
        AND ($3::text IS NULL OR (lower(t.name), t.id) > ($3::text, $4::uuid))
        AND ${isResponsibleSql("t.id", "$6")}
      ORDER BY lower(t.name), t.id
      LIMIT $5`,
    [
      workspaceId,
      input.archived,
      input.after?.name ?? null,
      input.after?.id ?? null,
      input.limit,
      input.responsibleGroupId ?? null,
    ],
  );
  return rows.map(({ sortName, ...teamspace }) => ({ teamspace, sortName }));
}

export type TeamspacePage = {
  items: Teamspace[];
  /** Where the next page starts; null on the last page. */
  next: TeamspacePageCursor | null;
};

/**
 * One page of the teamspaces of a workspace that the actor sees, sorted by lower(name), id: those
 * in use, or the archived ones, or of those the ones a group is responsible for. Null when the
 * workspace does not exist for the actor.
 */
export function listTeamspacesPage(
  actor: Actor,
  workspaceId: string,
  input: {
    archived: boolean;
    limit: number;
    after: TeamspacePageCursor | null;
    responsibleGroupId?: string;
  },
): Promise<TeamspacePage | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    if ((await selectWorkspaceName(client, workspaceId)) === null) return null;
    // One extra row tells whether another page follows.
    const found = await selectTeamspaces(client, workspaceId, {
      ...input,
      limit: input.limit + 1,
    });
    const page = found.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map(({ teamspace }) => teamspace),
      next:
        found.length > input.limit && last
          ? { name: last.sortName, id: last.teamspace.id }
          : null,
    };
  });
}

export type WorkspaceTeamspaces = {
  workspaceName: string;
  /** `canManage`: whether the account may rename and archive it. */
  teamspaces: (Teamspace & { canManage: boolean })[];
  canCreate: boolean;
};

/**
 * What the page of a workspace shows: all teamspaces the actor sees, those in use or the archived
 * ones, and whether it may create one. Null when the workspace does not exist for the actor.
 */
export function getWorkspaceTeamspaces(
  actor: Actor,
  workspaceId: string,
  { archived }: { archived: boolean },
): Promise<WorkspaceTeamspaces | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const workspaceName = await selectWorkspaceName(client, workspaceId);
    if (workspaceName === null) return null;
    const found = await selectTeamspaces(client, workspaceId, {
      archived,
      limit: null,
      after: null,
    });
    const { rows } = await client.query<{ id: string }>(
      "SELECT app.places_with_permission('project.manage') AS id",
    );
    const managed = new Set(rows.map(({ id }) => id));
    return {
      workspaceName,
      teamspaces: found.map(({ teamspace }) => ({
        ...teamspace,
        canManage: managed.has(teamspace.id),
      })),
      canCreate: await clientHasWorkspacePermission(
        client,
        workspaceId,
        "teamspaces.create",
      ),
    };
  });
}

function recordTeamspace(
  client: PoolClient,
  { id, workspaceId, version }: Teamspace,
): Promise<void> {
  return recordChange(client, {
    workspaceId,
    projectId: id,
    objectType: "teamspace",
    objectId: id,
    kind: "upsert",
    version,
  });
}

export type CreateTeamspaceResult =
  | { status: "created"; teamspace: Teamspace }
  | {
      status:
        | "not_found"
        | "forbidden"
        | "invalid_name"
        | "invalid_description"
        | NewResponsibleGroupRefusal;
    };

/**
 * Creates a teamspace and makes the actor its manager, and with a group of the actor that one
 * responsible, which a token may not do. Needs teamspaces.create in the workspace.
 * Inserted without RETURNING under an id made here: the row passes the SELECT policy only with the
 * first membership.
 */
export async function createTeamspace(
  actor: Actor,
  workspaceId: string,
  input: {
    name: string;
    description?: string;
    responsibleGroup?: NewResponsibleGroup;
    /** When others name it already. Never one that a client chose. */
    id?: string;
  },
): Promise<CreateTeamspaceResult> {
  const name = normalizeTeamspaceName(input.name);
  if (name === null) return { status: "invalid_name" };
  const description = normalizeTeamspaceDescription(input.description ?? "");
  if (description === null) return { status: "invalid_description" };
  if (!UUID.test(workspaceId)) return { status: "not_found" };
  const { responsibleGroup, id = randomUUID() } = input;
  return withActingAccount(actor, async (client) => {
    if ((await selectWorkspaceName(client, workspaceId)) === null) {
      return { status: "not_found" as const };
    }
    if (
      !(await clientHasWorkspacePermission(
        client,
        workspaceId,
        "teamspaces.create",
      )) ||
      (responsibleGroup && actor.tokenId !== undefined)
    ) {
      return { status: "forbidden" as const };
    }
    const refused =
      responsibleGroup &&
      (await lockNewResponsibleGroup(client, workspaceId, responsibleGroup));
    if (refused) return { status: refused };
    await client.query(
      "INSERT INTO teamspace (id, workspace_id, name, description) VALUES ($1, $2, $3, $4)",
      [id, workspaceId, name, description],
    );
    await addFirstManager(client, "teamspace", { id, workspaceId }, actor);
    if (responsibleGroup) {
      await addNewResponsibleGroup(client, id, responsibleGroup);
    }
    const teamspace = (await selectTeamspace(client, id))!;
    await recordTeamspace(client, teamspace);
    return { status: "created" as const, teamspace };
  });
}

export type TeamspaceChange = {
  /** The version the change is based on. */
  version: number;
  name?: string;
  description?: string;
  /** Archiving an archived one keeps its first archive time, false brings it back. */
  archived?: boolean;
  /** One of the groups with a role in it, null for none. Not for a token. */
  responsibleGroupId?: string | null;
};

export type ChangeTeamspaceResult =
  | { status: "changed"; teamspace: Teamspace }
  | {
      status:
        | "not_found"
        | "forbidden"
        | "invalid_name"
        | "invalid_description"
        | ResponsibleGroupRefusal
        /** Without the leads of the former group nobody else would manage it. */
        | "last_manager";
    }
  | VersionConflict;

/**
 * Renames, describes, archives, brings back and sets the responsible group. Needs project.manage in
 * the teamspace.
 */
export async function changeTeamspace(
  actor: Actor,
  teamspaceId: string,
  change: TeamspaceChange,
): Promise<ChangeTeamspaceResult> {
  const name =
    change.name === undefined ? undefined : normalizeTeamspaceName(change.name);
  if (name === null) return { status: "invalid_name" };
  const description =
    change.description === undefined
      ? undefined
      : normalizeTeamspaceDescription(change.description);
  if (description === null) return { status: "invalid_description" };
  if (!UUID.test(teamspaceId)) return { status: "not_found" };
  const { responsibleGroupId } = change;
  return withActingAccount<ChangeTeamspaceResult>(actor, async (client) => {
    const may = (permission: "project.view" | "project.manage") =>
      clientHasPlacePermission(client, "teamspace", teamspaceId, permission);
    if (!(await may("project.view"))) return { status: "not_found" as const };
    if (responsibleGroupId !== undefined) {
      if (actor.tokenId !== undefined) return { status: "forbidden" };
      await lockResponsibleGroup(client, teamspaceId, responsibleGroupId);
    }
    if (!(await may("project.manage"))) return { status: "forbidden" as const };
    const conflict = await lockVersion(
      client,
      "teamspace",
      teamspaceId,
      change.version,
    );
    if (conflict) return conflict;
    const responsible =
      responsibleGroupId === undefined
        ? "same"
        : await checkResponsibleGroup(client, teamspaceId, responsibleGroupId);
    if (responsible !== "same" && responsible !== "change") {
      return { status: responsible };
    }
    await client.query(
      `UPDATE teamspace
          SET name = COALESCE($2::text, name),
              description = COALESCE($3::text, description),
              archived_at = CASE $4::boolean WHEN true THEN COALESCE(archived_at, now())
                                             WHEN false THEN NULL
                                             ELSE archived_at END,
              version = version + $5::integer
        WHERE id = $1`,
      [
        teamspaceId,
        name ?? null,
        description ?? null,
        change.archived ?? null,
        // The responsible group is part of it. This only wakes the trigger, which sets the version.
        responsible === "change" ? 1 : 0,
      ],
    );
    if (responsibleGroupId !== undefined && responsible === "change") {
      await setResponsibleGroup(client, teamspaceId, responsibleGroupId);
    }
    const teamspace = (await selectTeamspace(client, teamspaceId))!;
    await recordTeamspace(client, teamspace);
    return { status: "changed" as const, teamspace };
  }).catch((error: unknown) => {
    if (isLastManagerError(error)) return { status: "last_manager" as const };
    throw error;
  });
}
