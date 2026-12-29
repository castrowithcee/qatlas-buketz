import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
import {
  ACTING_AGENT_SQL,
  CLAIM_HOLDS,
  CLAIM_SQL,
  recordTaskEvent,
  type Claim,
} from "@/lib/tasks";
import { CLAIM_DEFAULT_MINUTES } from "./rules";

export * from "./next";

/**
 * Claims: whoever works on a task claims it for a limited time, which excludes everybody else,
 * also another agent of the same account. A claim is no part of the version of the task. It ends
 * when it expires or is released, and as soon as the claimant may no longer edit the task.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Access = {
  id: string;
  workspaceId: string;
  version: number;
  editable: boolean;
  /** Whether another agent is to do it than the one that acts. A person in a session is none. */
  reserved: boolean;
  /** Whether the actor may extend and release the claim. Null without one. */
  changeable: boolean | null;
  claim: Claim | null;
};

async function selectAccess(
  client: PoolClient,
  taskId: string,
): Promise<Access | null> {
  if (!UUID.test(taskId)) return null;
  const result = await client.query<Access>(
    `SELECT t.id, t.workspace_id AS "workspaceId", t.version,
            app.has_task_permission(t.id, 'project.edit') AS editable,
            COALESCE(app.acting_token() IS NOT NULL AND t.agent_id <> ${ACTING_AGENT_SQL}, false) AS reserved,
            (SELECT app.may_change_claim(c.task_id, c.created_by, c.created_by_token)
               FROM task_claim c WHERE c.task_id = t.id AND ${CLAIM_HOLDS}) AS changeable,
            ${CLAIM_SQL} AS claim
       FROM task t WHERE t.id = $1`,
    [taskId],
  );
  return result.rows[0] ?? null;
}

const selectClaim = async (client: PoolClient, taskId: string) =>
  (await selectAccess(client, taskId))?.claim ?? null;

/** Records the claim in the history and, for the other clients, as a change of the task. */
const record = (
  client: PoolClient,
  task: Access,
  before: Claim | null,
  after: Claim | null,
) => {
  const value = (claim: Claim | null) =>
    claim && { expiresAt: claim.expiresAt };
  return recordTaskEvent(client, task, [
    { field: "claim", oldValue: value(before), newValue: value(after) },
  ]);
};

type Denied = { status: "not_found" | "forbidden" };
export type ClaimTaskResult =
  | { status: "claimed"; claim: Claim }
  /** Null when that claim ended in the meantime. */
  | { status: "task_claimed"; claim: Claim | null }
  | { status: "other_agent" }
  | Denied;

/** Claims a task that nobody has claimed and that no other agent is to do. Needs project.edit. */
export function claimTask(
  actor: Actor,
  taskId: string,
  minutes = CLAIM_DEFAULT_MINUTES,
): Promise<ClaimTaskResult> {
  return withActingAccount(actor, (client) =>
    addClaim(client, taskId, minutes),
  );
}

/** claimTask inside a transaction of the actor. */
export async function addClaim(
  client: PoolClient,
  taskId: string,
  minutes: number,
): Promise<ClaimTaskResult> {
  const task = await selectAccess(client, taskId);
  if (!task) return { status: "not_found" as const };
  if (!task.editable) return { status: "forbidden" as const };
  if (task.reserved) return { status: "other_agent" as const };
  await client.query(
    `DELETE FROM task_claim c WHERE c.task_id = $1 AND NOT ${CLAIM_HOLDS}`,
    [task.id],
  );
  // Of several at the same time the primary key lets one through, the others wait here for it.
  const added = await client.query(
    `INSERT INTO task_claim (task_id, workspace_id, expires_at)
       VALUES ($1, $2, now() + make_interval(mins => $3)) ON CONFLICT (task_id) DO NOTHING`,
    [task.id, task.workspaceId, minutes],
  );
  const claim = await selectClaim(client, task.id);
  if (!added.rowCount) return { status: "task_claimed" as const, claim };
  await record(client, task, null, claim);
  return { status: "claimed" as const, claim: claim! };
}

/** The task with its claim, once the actor may change that claim. */
async function changeableClaim(
  client: PoolClient,
  taskId: string,
): Promise<Access | Denied | { status: "not_claimed" }> {
  const task = await selectAccess(client, taskId);
  if (!task) return { status: "not_found" };
  if (!task.editable) return { status: "forbidden" };
  if (!task.claim) return { status: "not_claimed" };
  return task.changeable ? task : { status: "forbidden" };
}

export type ExtendClaimResult =
  { status: "extended"; claim: Claim } | { status: "not_claimed" } | Denied;

/** Lets a claim end this many minutes from now. For the claimant and with project.manage. */
export function extendClaim(
  actor: Actor,
  taskId: string,
  minutes = CLAIM_DEFAULT_MINUTES,
): Promise<ExtendClaimResult> {
  return withActingAccount(actor, async (client) => {
    const task = await changeableClaim(client, taskId);
    if ("status" in task) return task;
    const extended = await client.query(
      `UPDATE task_claim c SET expires_at = now() + make_interval(mins => $2)
        WHERE c.task_id = $1 AND ${CLAIM_HOLDS}`,
      [task.id, minutes],
    );
    if (!extended.rowCount) return { status: "not_claimed" as const };
    const claim = (await selectClaim(client, task.id))!;
    await record(client, task, task.claim, claim);
    return { status: "extended" as const, claim };
  });
}

export type ReleaseClaimResult =
  { status: "released" } | { status: "not_claimed" } | Denied;

/** Ends a claim. For the claimant and with project.manage. */
export function releaseClaim(
  actor: Actor,
  taskId: string,
): Promise<ReleaseClaimResult> {
  return withActingAccount(actor, async (client) => {
    const task = await changeableClaim(client, taskId);
    if ("status" in task) return task;
    const released = await client.query(
      "DELETE FROM task_claim WHERE task_id = $1",
      [task.id],
    );
    if (!released.rowCount) return { status: "not_claimed" as const };
    await record(client, task, task.claim, null);
    return { status: "released" as const };
  });
}

/** Removes the claims that no longer hold and records it. For the worker. */
export async function endLapsedClaims(): Promise<void> {
  await query("SELECT app.end_lapsed_claims()");
}
