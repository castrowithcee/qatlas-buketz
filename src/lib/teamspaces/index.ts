import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import {
  clientHasPlacePermission,
  clientHasWorkspacePermission,
} from "@/lib/permissions";
import { addFirstManager } from "@/lib/places";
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
  version: number;
  /** The role the actor holds in it. Null for one who sees it without being a member. */
  roleName: string | null;
};

const COLUMNS = `t.id, t.workspace_id AS "workspaceId", t.name, t.description,
       t.archived_at IS NOT NULL AS archived, t.version,
       (SELECT r.name FROM place_member pm JOIN role r ON r.id = pm.role_id
         WHERE pm.place_id = t.id AND pm.user_id = app.acting_account()) AS "roleName"`;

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
  },
): Promise<{ teamspace: Teamspace; sortName: string }[]> {
  const { rows } = await client.query<Teamspace & { sortName: string }>(
    `SELECT ${COLUMNS}, lower(t.name) AS "sortName"
       FROM teamspace t
      WHERE t.workspace_id = $1 AND (t.archived_at IS NOT NULL) = $2::boolean
        AND ($3::text IS NULL OR (lower(t.name), t.id) > ($3::text, $4::uuid))
      ORDER BY lower(t.name), t.id
      LIMIT $5`,
    [
      workspaceId,
      input.archived,
      input.after?.name ?? null,
      input.after?.id ?? null,
      input.limit,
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
 * in use, or the archived ones. Null when the workspace does not exist for the actor.
 */
export function listTeamspacesPage(
  actor: Actor,
  workspaceId: string,
  input: {
    archived: boolean;
    limit: number;
    after: TeamspacePageCursor | null;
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
  teamspaces: Teamspace[];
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
    return {
      workspaceName,
      teamspaces: found.map(({ teamspace }) => teamspace),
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
        "not_found" | "forbidden" | "invalid_name" | "invalid_description";
    };

/**
 * Creates a teamspace and makes the actor its manager. Needs teamspaces.create in the workspace.
 * Inserted without RETURNING under an id made here: the row passes the SELECT policy only with the
 * first membership.
 */
export async function createTeamspace(
  actor: Actor,
  workspaceId: string,
  input: { name: string; description?: string },
): Promise<CreateTeamspaceResult> {
  const name = normalizeTeamspaceName(input.name);
  if (name === null) return { status: "invalid_name" };
  const description = normalizeTeamspaceDescription(input.description ?? "");
  if (description === null) return { status: "invalid_description" };
  if (!UUID.test(workspaceId)) return { status: "not_found" };
  const id = randomUUID();
  return withActingAccount(actor, async (client) => {
    if ((await selectWorkspaceName(client, workspaceId)) === null) {
      return { status: "not_found" as const };
    }
    if (
      !(await clientHasWorkspacePermission(
        client,
        workspaceId,
        "teamspaces.create",
      ))
    ) {
      return { status: "forbidden" as const };
    }
    await client.query(
      "INSERT INTO teamspace (id, workspace_id, name, description) VALUES ($1, $2, $3, $4)",
      [id, workspaceId, name, description],
    );
    await addFirstManager(client, "teamspace", { id, workspaceId }, actor);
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
};

export type ChangeTeamspaceResult =
  | { status: "changed"; teamspace: Teamspace }
  | {
      status:
        "not_found" | "forbidden" | "invalid_name" | "invalid_description";
    }
  | VersionConflict;

/** Renames, describes, archives and brings back. Needs project.manage in the teamspace. */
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
  return withActingAccount(actor, async (client) => {
    const may = (permission: "project.view" | "project.manage") =>
      clientHasPlacePermission(client, "teamspace", teamspaceId, permission);
    if (!(await may("project.view"))) return { status: "not_found" as const };
    if (!(await may("project.manage"))) return { status: "forbidden" as const };
    const conflict = await lockVersion(
      client,
      "teamspace",
      teamspaceId,
      change.version,
    );
    if (conflict) return conflict;
    await client.query(
      `UPDATE teamspace
          SET name = COALESCE($2::text, name),
              description = COALESCE($3::text, description),
              archived_at = CASE $4::boolean WHEN true THEN COALESCE(archived_at, now())
                                             WHEN false THEN NULL
                                             ELSE archived_at END
        WHERE id = $1`,
      [teamspaceId, name ?? null, description ?? null, change.archived ?? null],
    );
    const teamspace = (await selectTeamspace(client, teamspaceId))!;
    await recordTeamspace(client, teamspace);
    return { status: "changed" as const, teamspace };
  });
}
