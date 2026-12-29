import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { hasConfirmedTotp } from "@/lib/auth/instance-admin";
import { withActingAccount } from "@/lib/db";
import {
  isProjectPermission,
  isWorkspacePermission,
  type ProjectPermission,
  type WorkspacePermission,
} from "./catalog";

export {
  PERMISSIONS,
  PROJECT_PERMISSIONS,
  WORKSPACE_PERMISSIONS,
  isPermission,
  isProjectPermission,
  isWorkspacePermission,
  type Permission,
  type ProjectPermission,
  type WorkspacePermission,
} from "./catalog";
export * from "./held";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the check needs of a database client; satisfied by pg's PoolClient. */
export type Queryable = {
  query: (
    text: string,
    values: unknown[],
  ) => Promise<{ rows: { allowed: boolean }[] }>;
};

/**
 * Whether the acting account of the transaction holds the permission in the workspace. For use
 * inside withActingAccount, so that a check and the following write share one transaction.
 * An unknown workspace or a missing membership is simply false.
 */
export async function clientHasWorkspacePermission(
  client: Queryable,
  workspaceId: string,
  permission: WorkspacePermission,
): Promise<boolean> {
  if (!isWorkspacePermission(permission)) {
    throw new Error("Unknown permission");
  }
  if (!UUID.test(workspaceId)) return false;
  const result = await client.query(
    "SELECT app.has_workspace_permission($1, $2) AS allowed",
    [workspaceId, permission],
  );
  return result.rows[0]?.allowed === true;
}

/** Whether the actor's account holds the permission in the workspace (own transaction). */
export function hasWorkspacePermission(
  actor: Actor,
  workspaceId: string,
  permission: WorkspacePermission,
): Promise<boolean> {
  return withActingAccount(actor, (client) =>
    clientHasWorkspacePermission(client, workspaceId, permission),
  );
}

export type AdministrationDenied = "not_found" | "forbidden" | "totp_required";

/**
 * Why the actor may not administer the workspace with this permission, null when it may. For use
 * inside withActingAccount, by operations that a token may run too. To an account that is no
 * member the workspace does not exist.
 */
export async function clientWorkspaceAdministrationDenied(
  client: Pick<PoolClient, "query">,
  actor: Actor,
  workspaceId: string,
  permission: WorkspacePermission,
): Promise<AdministrationDenied | null> {
  if (!UUID.test(workspaceId)) return "not_found";
  const member = await client.query<{ allowed: boolean }>(
    "SELECT app.is_workspace_member($1) AS allowed",
    [workspaceId],
  );
  if (!member.rows[0]?.allowed) return "not_found";
  if (!(await clientHasWorkspacePermission(client, workspaceId, permission))) {
    return "forbidden";
  }
  return (await hasConfirmedTotp(actor.accountId, client))
    ? null
    : "totp_required";
}

/** What holds content and has members. The names are those of app.place. */
export type PlaceKind = "project" | "teamspace" | "base" | "personal";
/** The kinds that take pages. Files lie in every kind of place. */
export type ContentPlaceKind = Exclude<PlaceKind, "base">;
/** The kinds that belong to a team. A personal area takes neither groups nor managers. */
export type TeamPlaceKind = Exclude<PlaceKind, "personal">;

/**
 * Whether the acting account of the transaction holds the permission in the place (which also needs
 * a membership in the owning workspace). For use inside withActingAccount. A place that is unknown,
 * hidden or of another kind is simply false.
 */
export async function clientHasPlacePermission(
  client: Queryable,
  kind: PlaceKind,
  placeId: string,
  permission: ProjectPermission,
): Promise<boolean> {
  if (!isProjectPermission(permission)) {
    throw new Error("Unknown permission");
  }
  if (!UUID.test(placeId)) return false;
  const result = await client.query(
    `SELECT app.has_place_permission($1, $2)
        AND EXISTS (SELECT 1 FROM place WHERE id = $1 AND kind = $3) AS allowed`,
    [placeId, permission, kind],
  );
  return result.rows[0]?.allowed === true;
}

/** The same for a project. */
export function clientHasProjectPermission(
  client: Queryable,
  projectId: string,
  permission: ProjectPermission,
): Promise<boolean> {
  return clientHasPlacePermission(client, "project", projectId, permission);
}

/** Whether the actor's account holds the permission in the place (own transaction). */
export function hasPlacePermission(
  kind: PlaceKind,
  actor: Actor,
  placeId: string,
  permission: ProjectPermission,
): Promise<boolean> {
  return withActingAccount(actor, (client) =>
    clientHasPlacePermission(client, kind, placeId, permission),
  );
}

/**
 * Whether the actor may have to do with webhooks and change rules at all, besides its permission in their place. A token
 * needs a right of its own for that.
 */
export async function clientMayAutomate(client: Queryable): Promise<boolean> {
  const { rows } = await client.query(
    "SELECT app.acting_token_may_automate() AS allowed",
    [],
  );
  return (rows as { allowed: boolean }[])[0]!.allowed;
}

/** The same for a project. */
export function hasProjectPermission(
  actor: Actor,
  projectId: string,
  permission: ProjectPermission,
): Promise<boolean> {
  return hasPlacePermission("project", actor, projectId, permission);
}
