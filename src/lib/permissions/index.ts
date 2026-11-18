import type { Actor } from "@/lib/auth/actor";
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

/**
 * Whether the acting account of the transaction holds the project permission through its project
 * membership (which also needs a membership in the owning workspace). For use inside
 * withActingAccount. An unknown project or a missing membership is simply false.
 */
export async function clientHasProjectPermission(
  client: Queryable,
  projectId: string,
  permission: ProjectPermission,
): Promise<boolean> {
  if (!isProjectPermission(permission)) {
    throw new Error("Unknown permission");
  }
  if (!UUID.test(projectId)) return false;
  const result = await client.query(
    "SELECT app.has_project_permission($1, $2) AS allowed",
    [projectId, permission],
  );
  return result.rows[0]?.allowed === true;
}

/** Whether the actor's account holds the permission in the project (own transaction). */
export function hasProjectPermission(
  actor: Actor,
  projectId: string,
  permission: ProjectPermission,
): Promise<boolean> {
  return withActingAccount(actor, (client) =>
    clientHasProjectPermission(client, projectId, permission),
  );
}
