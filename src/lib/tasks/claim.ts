import { entryActor, instant, type EntryActor } from "./sql";

/** Who works on a task and until when. The operations are in src/lib/agent-work. */
export type Claim = { claimant: EntryActor; expiresAt: string };

/** SQL condition for a row c of task_claim: neither expired nor without the right to edit. */
export const CLAIM_HOLDS =
  "app.claim_holds(c.task_id, c.created_by, c.created_by_token, c.expires_at)";

const held = (columns: string) =>
  `SELECT ${columns} FROM task_claim c WHERE c.task_id = t.id AND ${CLAIM_HOLDS}`;

/** SQL for the claim of the task t, NULL without one. */
export const CLAIM_SQL = `(${held(
  `json_build_object('claimant', ${entryActor("c")}, 'expiresAt', ${instant("c.expires_at")})`,
)})`;
// OFFSET 0 keeps it a lookup per task instead of a join with all claims.
export const IS_CLAIMED_SQL = `EXISTS (${held("1")} OFFSET 0)`;
