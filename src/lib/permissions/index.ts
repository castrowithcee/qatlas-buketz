import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { isPermission, type Permission } from "./catalog";

export { PERMISSIONS, isPermission, type Permission } from "./catalog";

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
  permission: Permission,
): Promise<boolean> {
  if (!isPermission(permission)) {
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
  permission: Permission,
): Promise<boolean> {
  return withActingAccount(actor, (client) =>
    clientHasWorkspacePermission(client, workspaceId, permission),
  );
}
