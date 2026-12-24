import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import type { AdministrationDenied } from "@/lib/permissions";
import { isLastManagerError } from "@/lib/places";
import { recordChange } from "@/lib/sync";
import { normalizeGroupDescription, normalizeGroupName } from "./rules";
import {
  GROUP_COLUMNS,
  groupAdministrationDenied,
  lockGroup,
  pageOf,
  selectGroup,
  UUID,
  type Group,
  type GroupCursor,
} from "./shared";

export * from "./members";
export * from "./overview";
export * from "./places";
export * from "./responsible";
export * from "./rules";
export type { Group, GroupCursor } from "./shared";

/**
 * Groups of a workspace: accounts that hold a role in a place together. Changing them and their
 * members needs members.manage, a confirmed TOTP and a person, never a token. Who else sees a group
 * is decided by row level security (app.visible_groups). What a group gives is in ./places, what its
 * leads get in ./responsible.
 */

/** One group; null when it does not exist for the actor. */
export function getGroup(
  actor: Actor,
  workspaceId: string,
  groupId: string,
): Promise<Group | null> {
  return withActingAccount(actor, (client) =>
    selectGroup(client, workspaceId, groupId),
  );
}

export type GroupPage = {
  workspaceName: string;
  items: Group[];
  /** Where the next page starts; null on the last page. */
  next: GroupCursor | null;
  /** Null when the actor may change the groups. */
  denied: Exclude<AdministrationDenied, "not_found"> | null;
};

/**
 * The groups of a workspace that the actor sees, sorted by lower(name), id: a page of them, or all
 * without a limit. Null when the workspace does not exist for the actor.
 */
export function listGroups(
  actor: Actor,
  workspaceId: string,
  input: { limit: number | null; after: GroupCursor | null } = {
    limit: null,
    after: null,
  },
): Promise<GroupPage | null> {
  return withActingAccount(actor, async (client) => {
    const denied = await groupAdministrationDenied(client, actor, workspaceId);
    if (denied === "not_found") return null;
    const workspace = await client.query<{ name: string }>(
      "SELECT name FROM workspace WHERE id = $1",
      [workspaceId],
    );
    // One extra row tells whether another page follows.
    const { rows } = await client.query<Group & { sortName: string }>(
      `SELECT ${GROUP_COLUMNS}, lower(g.name) AS "sortName"
         FROM account_group g
        WHERE g.workspace_id = $1
          AND ($2::text IS NULL OR (lower(g.name), g.id) > ($2::text, $3::uuid))
        ORDER BY lower(g.name), g.id
        LIMIT $4`,
      [
        workspaceId,
        input.after?.name ?? null,
        input.after?.id ?? null,
        input.limit === null ? null : input.limit + 1,
      ],
    );
    const { items, next } = pageOf(rows, input.limit);
    return { workspaceName: workspace.rows[0]!.name, items, next, denied };
  });
}

function recordGroup(
  client: PoolClient,
  { id, workspaceId, version }: Group,
  kind: "upsert" | "delete" = "upsert",
): Promise<void> {
  return recordChange(client, {
    workspaceId,
    projectId: null,
    objectType: "group",
    objectId: id,
    kind,
    version,
  });
}

export type CreateGroupResult =
  | { status: "created"; group: Group }
  | { status: AdministrationDenied | "invalid_name" | "invalid_description" };

/** Creates a group without members and roles. */
export async function createGroup(
  actor: Actor,
  workspaceId: string,
  input: { name: string; description?: string },
): Promise<CreateGroupResult> {
  const name = normalizeGroupName(input.name);
  if (name === null) return { status: "invalid_name" };
  const description = normalizeGroupDescription(input.description ?? "");
  if (description === null) return { status: "invalid_description" };
  const id = randomUUID();
  return withActingAccount(actor, async (client) => {
    const denied = await groupAdministrationDenied(client, actor, workspaceId);
    if (denied) return { status: denied };
    await client.query(
      "INSERT INTO account_group (id, workspace_id, name, description) VALUES ($1, $2, $3, $4)",
      [id, workspaceId, name, description],
    );
    const group = (await selectGroup(client, workspaceId, id))!;
    await recordGroup(client, group);
    return { status: "created" as const, group };
  });
}

export type GroupChange = {
  /** The version the change is based on. */
  version: number;
  name?: string;
  description?: string;
};

export type ChangeGroupResult =
  | { status: "changed"; group: Group }
  | { status: AdministrationDenied | "invalid_name" | "invalid_description" }
  | VersionConflict;

/** Renames and describes. The members and roles of a group do not count for its version. */
export async function changeGroup(
  actor: Actor,
  workspaceId: string,
  groupId: string,
  change: GroupChange,
): Promise<ChangeGroupResult> {
  const name =
    change.name === undefined ? undefined : normalizeGroupName(change.name);
  if (name === null) return { status: "invalid_name" };
  const description =
    change.description === undefined
      ? undefined
      : normalizeGroupDescription(change.description);
  if (description === null) return { status: "invalid_description" };
  if (!UUID.test(groupId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    await lockGroup(client, groupId);
    const denied = await groupAdministrationDenied(client, actor, workspaceId);
    if (denied) return { status: denied };
    if (!(await selectGroup(client, workspaceId, groupId))) {
      return { status: "not_found" as const };
    }
    const conflict = await lockVersion(
      client,
      "account_group",
      groupId,
      change.version,
    );
    if (conflict) return conflict;
    await client.query(
      `UPDATE account_group
          SET name = COALESCE($2::text, name), description = COALESCE($3::text, description)
        WHERE id = $1`,
      [groupId, name ?? null, description ?? null],
    );
    const group = (await selectGroup(client, workspaceId, groupId))!;
    await recordGroup(client, group);
    return { status: "changed" as const, group };
  });
}

export type DeleteGroupResult =
  | { status: "deleted" }
  | {
      status:
        | AdministrationDenied
        /** Somewhere nobody else would manage the place. */
        | "last_manager";
    }
  | VersionConflict;

/** Deletes a group. Its members lose what they had through it alone. */
export async function deleteGroup(
  actor: Actor,
  workspaceId: string,
  groupId: string,
  version: number,
): Promise<DeleteGroupResult> {
  if (!UUID.test(groupId)) return { status: "not_found" };
  return withActingAccount<DeleteGroupResult>(actor, async (client) => {
    await lockGroup(client, groupId);
    const denied = await groupAdministrationDenied(client, actor, workspaceId);
    if (denied) return { status: denied };
    const group = await selectGroup(client, workspaceId, groupId);
    if (!group) return { status: "not_found" };
    const conflict = await lockVersion(
      client,
      "account_group",
      groupId,
      version,
    );
    if (conflict) return conflict;
    await client.query("DELETE FROM account_group WHERE id = $1", [groupId]);
    await recordGroup(client, group, "delete");
    return { status: "deleted" };
  }).catch((error: unknown) => {
    if (isLastManagerError(error)) return { status: "last_manager" as const };
    throw error;
  });
}
