import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
import { enqueue } from "@/lib/jobs";
import type {
  WorkspaceBegin,
  WorkspaceBeginFailure,
  WorkspaceSet,
} from "./begin-rules";

/**
 * What a new workspace begins with. The worker makes a set of templates in the name of an owner, see begin-job.ts.
 * Whoever creates the workspace chooses it, or an owner in person while the workspace is empty. Only owners learn what
 * became of it.
 */

export const WORKSPACE_BEGIN_JOB = "workspaces.begin";
const ATTEMPTS = 3;

export type BeginOrder = {
  /** The owner in whose name everything is made. */
  actor: Actor;
  workspaceId: string;
  orderId: string;
};

/** False when another order waits already or the workspace is not empty any more. */
export async function orderBegin(
  client: PoolClient,
  ownerId: string,
  workspaceId: string,
  set: WorkspaceSet,
): Promise<boolean> {
  const { rows } = await client.query<{ id: string | null }>(
    "SELECT app.order_workspace_begin($1, $2) AS id",
    [workspaceId, set],
  );
  const orderId = rows[0]!.id;
  if (orderId === null) return false;
  const order: BeginOrder = {
    actor: { accountId: ownerId },
    workspaceId,
    orderId,
  };
  const options = { maxAttempts: ATTEMPTS, client };
  await enqueue(WORKSPACE_BEGIN_JOB, order, options);
  return true;
}

type BeginRow = {
  isEmpty: boolean;
  status: "pending" | "done" | "failed" | "closed" | null;
  set: WorkspaceSet;
  reason: WorkspaceBeginFailure;
};

/** Null for whoever is no owner of the workspace in person. */
async function selectBegin(
  client: PoolClient,
  workspaceId: string,
): Promise<BeginRow | null> {
  const { rows } = await client.query<BeginRow>(
    `SELECT app.workspace_is_empty(w.id) AS "isEmpty", b.status, b.template_set AS set, b.reason
       FROM workspace w LEFT JOIN workspace_begin b ON b.workspace_id = w.id
      WHERE w.id = $1 AND app.acting_token() IS NULL AND app.has_workspace_permission(w.id, 'places.manage')`,
    [workspaceId],
  );
  return rows[0] ?? null;
}

/** Null when there is nothing to show: for everybody but owners, once something is there, and after it was closed. */
export function getWorkspaceBegin(
  actor: Actor,
  workspaceId: string,
): Promise<WorkspaceBegin | null> {
  return withActingAccount(actor, async (client) => {
    const row = await selectBegin(client, workspaceId);
    if (!row) return null;
    const { status, isEmpty, set, reason } = row;
    if (status === "pending") return { status, set };
    if (!isEmpty || status === "closed") return null;
    return status === "failed"
      ? { status, set, reason }
      : { status: "open" as const };
  });
}

/** set: null leaves the workspace empty and closes the choice for all its owners. */
export function beginWorkspace(
  actor: Actor,
  workspaceId: string,
  set: WorkspaceSet | null,
): Promise<{ status: "ordered" | "closed" | "unavailable" | "forbidden" }> {
  return withActingAccount(actor, async (client) => {
    if (!(await selectBegin(client, workspaceId))) {
      return { status: "forbidden" as const };
    }
    if (set === null) {
      await client.query("SELECT app.close_workspace_begin($1)", [workspaceId]);
      return { status: "closed" as const };
    }
    return (await orderBegin(client, actor.accountId, workspaceId, set))
      ? { status: "ordered" as const }
      : { status: "unavailable" as const };
  });
}

/** Ends the orders that no job works on any more. */
export async function cleanUpWorkspaceBegins(): Promise<void> {
  await query("SELECT app.clean_workspace_begins()", []);
}
