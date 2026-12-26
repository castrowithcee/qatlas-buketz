import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { pageOf, UUID, type GroupCursor } from "@/lib/groups/shared";
import {
  clientWorkspaceAdministrationDenied,
  isPermission,
  PROJECT_PERMISSIONS,
  WORKSPACE_PERMISSIONS,
  type AdministrationDenied,
  type Permission,
} from "@/lib/permissions";
import { isLastManagerError } from "@/lib/places";
import { recordChange } from "@/lib/sync";
import { normalizeRoleName } from "./rules";

export * from "./rules";

/**
 * Roles of a workspace: the predefined ones and its own. Changing the own ones needs roles.manage, a
 * confirmed TOTP and a person, never a token. The database decides everything but the TOTP
 * (app.create_role, app.change_role, app.delete_role): the runtime role cannot write a role otherwise.
 * What a change does to the members is recorded by it too. Row level security (app.visible_roles)
 * decides who sees an own role.
 */

/** A workspace role is held by a member of the workspace, one of a place by a member or group there. */
export type RoleLevel = "workspace" | "place";

export type RoleUsage = {
  /** Memberships with the role: people of the workspace, or people in places. */
  members: number;
  /** Groups with the role in a place, once per place. */
  groups: number;
  /** Open invitations, expired ones included. */
  invitations: number;
};

export type Role = {
  id: string;
  level: RoleLevel;
  name: string;
  /** In the order of the catalog. */
  permissions: Permission[];
  /** Belongs to every workspace and never changes. */
  predefined: boolean;
  /** Without anything of personal areas. Null unless the actor holds roles.manage. */
  usage: RoleUsage | null;
  /** Of its name and permissions. Who has the role does not count for it. */
  version: number;
  /**
   * Whether the actor may change and delete it: not a predefined one, nor one with a workspace permission
   * that the actor does not hold. A role of a place can still be refused where it is used.
   */
  canChange: boolean;
};

const COLUMNS = `r.id, CASE r.level WHEN 'project' THEN 'place' ELSE r.level END AS level, r.name,
       r.workspace_id IS NULL AS predefined, r.version,
       (SELECT COALESCE(json_agg(rp.permission), '[]') FROM role_permission rp WHERE rp.role_id = r.id) AS permissions,
       CASE WHEN u.role_id IS NOT NULL THEN
         json_build_object('members', u.members, 'groups', u.groups, 'invitations', u.invitations) END AS usage`;
const FROM = `FROM role r LEFT JOIN app.role_usage($1) u ON u.role_id = r.id
        WHERE (r.workspace_id IS NULL OR r.workspace_id = $1)`;

type Row = Omit<Role, "canChange">;

/** What only the predefined owner brings along. */
const OWNER_ONLY = new Set<Permission>(["places.manage", "personal.inspect"]);

/** What the actor may put into a role of the workspace, nothing when it may not change any. */
async function grantablePermissions(
  client: PoolClient,
  workspaceId: string,
  denied: AdministrationDenied | null,
): Promise<Permission[]> {
  if (denied) return [];
  const { rows } = await client.query<{ permission: Permission }>(
    `SELECT p AS permission FROM unnest($2::text[]) p
      WHERE p <> 'places.manage' AND app.has_workspace_permission($1, p)`,
    [workspaceId, [...WORKSPACE_PERMISSIONS]],
  );
  const held = new Set(rows.map(({ permission }) => permission));
  return [
    ...WORKSPACE_PERMISSIONS.filter((permission) => held.has(permission)),
    ...PROJECT_PERMISSIONS,
  ];
}

function toRole(row: Row, grantable: Permission[]): Role {
  const all: readonly Permission[] =
    row.level === "workspace" ? WORKSPACE_PERMISSIONS : PROJECT_PERMISSIONS;
  return {
    ...row,
    permissions: all.filter((it) => row.permissions.includes(it)),
    canChange:
      !row.predefined &&
      grantable.length > 0 &&
      row.permissions.every((it) => grantable.includes(it)),
  };
}

/** Why the actor may not change the roles of the workspace, null when it may. */
async function roleAdministrationDenied(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
): Promise<AdministrationDenied | null> {
  const denied = await clientWorkspaceAdministrationDenied(
    client,
    actor,
    workspaceId,
    "roles.manage",
  );
  return denied ?? (actor.tokenId === undefined ? null : "forbidden");
}

export type RoleCursor = GroupCursor;
export type RolePage = {
  workspaceName: string;
  items: Role[];
  /** Where the next page starts; null on the last page. */
  next: RoleCursor | null;
  /** Null when the actor may change the roles. */
  denied: Exclude<AdministrationDenied, "not_found"> | null;
  /** What the actor may put into a role, of both levels. Empty when denied. */
  grantable: Permission[];
};

/**
 * The roles of a workspace that the actor sees, sorted by lower(name), id: a page of them, or all
 * without a limit. Null when the workspace does not exist for the actor.
 */
export function listRoles(
  actor: Actor,
  workspaceId: string,
  input: { limit: number | null; after: RoleCursor | null } = {
    limit: null,
    after: null,
  },
): Promise<RolePage | null> {
  return withActingAccount(actor, async (client) => {
    const denied = await roleAdministrationDenied(client, actor, workspaceId);
    if (denied === "not_found") return null;
    const workspace = await client.query<{ name: string }>(
      "SELECT name FROM workspace WHERE id = $1",
      [workspaceId],
    );
    const grantable = await grantablePermissions(client, workspaceId, denied);
    // One extra row tells whether another page follows.
    const { rows } = await client.query<Row & { sortName: string }>(
      `SELECT ${COLUMNS}, lower(r.name) AS "sortName"
         ${FROM}
          AND ($2::text IS NULL OR (lower(r.name), r.id) > ($2::text, $3::uuid))
        ORDER BY lower(r.name), r.id
        LIMIT $4`,
      [
        workspaceId,
        input.after?.name ?? null,
        input.after?.id ?? null,
        input.limit === null ? null : input.limit + 1,
      ],
    );
    const { items, next } = pageOf(rows, input.limit);
    return {
      workspaceName: workspace.rows[0]!.name,
      items: items.map((row) => toRole(row, grantable)),
      next,
      denied,
      grantable,
    };
  });
}

async function selectRole(
  client: PoolClient,
  workspaceId: string,
  roleId: string,
  grantable: Permission[],
): Promise<Role | null> {
  const { rows } = await client.query<Row>(
    `SELECT ${COLUMNS} ${FROM} AND r.id = $2`,
    [workspaceId, roleId],
  );
  return rows[0] ? toRole(rows[0], grantable) : null;
}

/** One role; null when it does not exist for the actor. */
export function getRole(
  actor: Actor,
  workspaceId: string,
  roleId: string,
): Promise<Role | null> {
  if (!UUID.test(roleId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const denied = await roleAdministrationDenied(client, actor, workspaceId);
    if (denied === "not_found") return null;
    return selectRole(
      client,
      workspaceId,
      roleId,
      await grantablePermissions(client, workspaceId, denied),
    );
  });
}

/** Calls one of the functions that write a role. A refusal has written nothing. */
async function outcome<Status extends string>(
  client: PoolClient,
  sql: string,
  values: unknown[],
): Promise<Status> {
  const { rows } = await client.query<{ status: Status }>(
    `SELECT ${sql} AS status`,
    values,
  );
  return rows[0]!.status;
}

/** Records the created or changed role and returns it. */
async function recordRole(
  client: PoolClient,
  workspaceId: string,
  roleId: string,
): Promise<Role> {
  const grantable = await grantablePermissions(client, workspaceId, null);
  const role = (await selectRole(client, workspaceId, roleId, grantable))!;
  await recordChange(client, {
    workspaceId,
    projectId: null,
    objectType: "role",
    objectId: roleId,
    kind: "upsert",
    version: role.version,
  });
  return role;
}

async function versionConflict(
  client: PoolClient,
  workspaceId: string,
  roleId: string,
): Promise<VersionConflict> {
  const role = (await selectRole(client, workspaceId, roleId, []))!;
  return { status: "version_conflict", currentVersion: role.version };
}

/** Why a role cannot look like this. */
export type RoleRefusal =
  | "invalid_name"
  /** The workspace or the predefined roles have one of the level with this name. */
  | "name_taken"
  /**
   * places.manage, one of the other level, or a role of a place without what its permissions include:
   * every one holds project.view, project.edit also project.comment, project.manage all.
   */
  | "invalid_permissions"
  /** The actor lacks a workspace permission of the role, as it is or as it would be. */
  | "permission_not_held";

export type CreateRoleResult =
  | { status: "created"; role: Role }
  | { status: AdministrationDenied | RoleRefusal };

/** Creates a role that nobody has yet. */
export function createRole(
  actor: Actor,
  workspaceId: string,
  input: { level: RoleLevel; name: string; permissions: Permission[] },
): Promise<CreateRoleResult> {
  const name = normalizeRoleName(input.name);
  if (name === null) return Promise.resolve({ status: "invalid_name" });
  if (!input.permissions.every(isPermission)) {
    return Promise.resolve({ status: "invalid_permissions" });
  }
  const id = randomUUID();
  return changingRoles<CreateRoleResult>(actor, workspaceId, async (client) => {
    const status = await outcome<"created" | RoleRefusal | "forbidden">(
      client,
      "app.create_role($1, $2, $3, $4, $5::text[])",
      [
        workspaceId,
        id,
        input.level === "place" ? "project" : input.level,
        name,
        input.permissions,
      ],
    );
    if (status !== "created") return { status };
    return {
      status,
      role: await recordRole(client, workspaceId, id),
    };
  });
}

/**
 * Creates a role with the permissions of another one, also of a predefined one. A copy of the owner is
 * none: it lacks places.manage, and personal.inspect, which is only given on purpose.
 */
export async function copyRole(
  actor: Actor,
  workspaceId: string,
  roleId: string,
  name: string,
): Promise<CreateRoleResult> {
  const role = await getRole(actor, workspaceId, roleId);
  if (!role) return { status: "not_found" };
  return createRole(actor, workspaceId, {
    level: role.level,
    name,
    permissions: role.permissions.filter(
      (it) => !(role.predefined && OWNER_ONLY.has(it)),
    ),
  });
}

export type ChangeRoleResult =
  | { status: "changed"; role: Role }
  | {
      status:
        | AdministrationDenied
        | RoleRefusal
        | "predefined"
        /** The role is used in a place where the actor lacks what it would add. */
        | "permission_not_held_where_used"
        /** Somewhere nobody else would manage the place. */
        | "last_manager"
        /** Nobody else could manage the members of the workspace. */
        | "last_admin";
    }
  | VersionConflict;

/** Renames a role and exchanges its permissions. Both apply at once to everybody who has it. */
export function changeRole(
  actor: Actor,
  workspaceId: string,
  roleId: string,
  change: {
    /** The version the change is based on. */
    version: number;
    name?: string;
    permissions?: Permission[];
  },
): Promise<ChangeRoleResult> {
  const name =
    change.name === undefined ? undefined : normalizeRoleName(change.name);
  if (name === null) return Promise.resolve({ status: "invalid_name" });
  if (change.permissions?.every(isPermission) === false) {
    return Promise.resolve({ status: "invalid_permissions" });
  }
  if (!UUID.test(roleId)) return Promise.resolve({ status: "not_found" });
  return changingRoles<ChangeRoleResult>(actor, workspaceId, async (client) => {
    const role = await selectRole(client, workspaceId, roleId, []);
    if (!role) return { status: "not_found" };
    const status = await outcome<
      Exclude<ChangeRoleResult["status"], "last_manager" | "last_admin">
    >(client, "app.change_role($1, $2, $3, $4, $5::text[])", [
      workspaceId,
      roleId,
      change.version,
      name ?? role.name,
      change.permissions ?? role.permissions,
    ]);
    if (status === "version_conflict") {
      return versionConflict(client, workspaceId, roleId);
    }
    if (status !== "changed") return { status };
    return { status, role: await recordRole(client, workspaceId, roleId) };
  }).catch(lastHolder);
}

export type DeleteRoleResult =
  | { status: "deleted" }
  | {
      status:
        | AdministrationDenied
        | "predefined"
        | "permission_not_held"
        /** Somebody has it, an open invitation included, so it takes a replacement. */
        | "role_in_use"
        /** Not another role of the same level in the workspace. */
        | "invalid_replacement"
        /** The actor could not give the replacement to everybody who has the role. */
        | "replacement_not_assignable"
        | "last_manager"
        | "last_admin";
    }
  | VersionConflict;

/** Deletes a role. Whoever has it, invitations and groups included, gets the replacement. */
export function deleteRole(
  actor: Actor,
  workspaceId: string,
  roleId: string,
  input: { version: number; replacementId: string | null },
): Promise<DeleteRoleResult> {
  const { version, replacementId } = input;
  if (!UUID.test(roleId)) return Promise.resolve({ status: "not_found" });
  if (replacementId !== null && !UUID.test(replacementId)) {
    return Promise.resolve({ status: "invalid_replacement" });
  }
  return changingRoles<DeleteRoleResult>(actor, workspaceId, async (client) => {
    const status = await outcome<
      Exclude<DeleteRoleResult["status"], "last_manager" | "last_admin">
    >(client, "app.delete_role($1, $2, $3, $4)", [
      workspaceId,
      roleId,
      version,
      replacementId,
    ]);
    if (status === "version_conflict") {
      return versionConflict(client, workspaceId, roleId);
    }
    if (status === "deleted") {
      await recordChange(client, {
        workspaceId,
        projectId: null,
        objectType: "role",
        objectId: roleId,
        kind: "delete",
        version,
      });
    }
    return { status };
  }).catch(lastHolder);
}

/** Deadlock and serialization failure: the transaction did nothing and may run again. */
const RETRYABLE = new Set(["40P01", "40001"]);
const MAX_ATTEMPTS = 5;

/** Runs change after the check of the right and the second factor. */
async function changingRoles<Result>(
  actor: Actor,
  workspaceId: string,
  change: (client: PoolClient) => Promise<Result>,
): Promise<Result | { status: AdministrationDenied }> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await withActingAccount<Result | { status: AdministrationDenied }>(
        actor,
        async (client) => {
          const denied = await roleAdministrationDenied(
            client,
            actor,
            workspaceId,
          );
          return denied ? { status: denied } : change(client);
        },
      );
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (attempt === MAX_ATTEMPTS || !code || !RETRYABLE.has(code)) {
        throw error;
      }
    }
  }
}

/** What the database refuses only after the change. */
function lastHolder(error: unknown): { status: "last_manager" | "last_admin" } {
  if (isLastManagerError(error)) return { status: "last_manager" };
  if (
    error instanceof Error &&
    error.message.includes("the last manager of the members stays")
  ) {
    return { status: "last_admin" };
  }
  throw error;
}
