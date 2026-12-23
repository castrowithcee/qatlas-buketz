import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { enqueueAfterChange } from "@/lib/jobs";
import {
  FORMAT_VERSION,
  type DescriptionSource,
  type StoredChange,
} from "@/lib/pages/collab";

/** How the description of a task is stored: a log of changes, see app.task_description_head. */

/** A new checkpoint is due when the changes since the last one reach either of them. */
const CHECKPOINT_CHANGES = 500;
const CHECKPOINT_BYTES = 256 * 1024;

/** The job that brings a task up to its description. Its payload names the task and who wrote last. */
export const TASK_DESCRIPTION_JOB = "task_description";

export const followSoon = (
  client: PoolClient,
  actor: Actor,
  taskId: string,
): Promise<void> =>
  enqueueAfterChange(client, TASK_DESCRIPTION_JOB, taskId, {
    taskId,
    accountId: actor.accountId,
    tokenId: actor.tokenId ?? null,
  });

const headOr = (column: string, own: string) =>
  `COALESCE((SELECT h.${column} FROM task_description_head h WHERE h.task_id = t.id), ${own})`;
/** SQL for the current description of the task t. Lists make do with what app.task holds. */
export const CURRENT_DESCRIPTION_SQL = {
  description: headOr("text", "t.description"),
  descriptionRevision: headOr("revision", "t.description_revision"),
};

/**
 * SQL condition for a task t whose description somebody changed in person a moment ago. OFFSET 0 keeps
 * it a lookup per task instead of a join with all of them.
 */
export const IS_BEING_WRITTEN_SQL = `EXISTS (
  SELECT 1 FROM task_description_head h
   WHERE h.task_id = t.id AND h.person_changed_at > now() - interval '2 minutes' OFFSET 0)`;

export type StoredDescription = {
  /** As the database writes it, because the conversion of the first text depends on it. */
  id: string;
  /** The revision the description has now. */
  current: number;
  /** Null when not everything it consists of is there any more. */
  source: DescriptionSource | null;
  /** Whether a change may be based on it: the current one, any other for a day after its successor. */
  isBase: boolean;
};

/**
 * A revision of the description, the current one without a number. Null when the actor does not see
 * the task. One statement and thereby one snapshot. Only for who may edit, others lack the log.
 */
export async function selectDescription(
  client: PoolClient,
  taskId: string,
  revision?: number,
): Promise<StoredDescription | null> {
  const { rows } = await client.query<{
    id: string;
    current: number;
    revision: number;
    isBase: boolean;
    text: string | null;
    stateRevision: number | null;
    format: number;
    state: Uint8Array;
    updates: Uint8Array[];
  }>(
    `SELECT t.id, n.current, r.revision,
            r.revision = n.current OR COALESCE(
              (SELECT c.created_at > now() - interval '24 hours' FROM task_description_change c
                WHERE c.task_id = t.id AND c.revision = r.revision + 1), false) AS "isBase",
            CASE WHEN h.state_revision IS NULL THEN COALESCE(h.text, t.description) END AS text,
            s.revision AS "stateRevision", s.format, s.state,
            ARRAY(SELECT c.yjs_update FROM task_description_change c
                   WHERE c.task_id = t.id AND c.revision > s.revision AND c.revision <= r.revision
                   ORDER BY c.revision) AS updates
       FROM task t
       LEFT JOIN task_description_head h ON h.task_id = t.id
      CROSS JOIN LATERAL (SELECT COALESCE(h.revision, 0) AS current) n
      CROSS JOIN LATERAL (SELECT COALESCE($2::integer, n.current) AS revision) r
       LEFT JOIN LATERAL (
         SELECT x.revision, x.format, x.state FROM task_description_state x
          WHERE x.task_id = t.id AND x.revision <= r.revision
          ORDER BY x.revision DESC LIMIT 1) s ON true
      WHERE t.id = $1`,
    [taskId, revision ?? null],
  );
  const row = rows[0];
  if (!row) return null;
  const { id, current, isBase, text } = row;
  let source: DescriptionSource | null = null;
  if (text !== null) source = { format: 0, taskId: id, text };
  else if (
    row.stateRevision !== null &&
    row.updates.length === row.revision - row.stateRevision
  ) {
    source = { format: row.format, updates: [row.state, ...row.updates] };
  }
  return { id, current, source, isBase };
}

/** Every change after the first revision up to the second one. */
export async function selectChanges(
  client: PoolClient,
  taskId: string,
  after: number,
  upTo: number,
): Promise<Uint8Array[]> {
  const { rows } = await client.query<{ update: Uint8Array }>(
    `SELECT yjs_update AS update FROM task_description_change
      WHERE task_id = $1 AND revision > $2 AND revision <= $3 ORDER BY revision`,
    [taskId, after, upTo],
  );
  return rows.map(({ update }) => update);
}

/** The blocks that anybody changed after the revision. */
export async function selectChangedBlocks(
  client: PoolClient,
  taskId: string,
  after: number,
): Promise<string[]> {
  const { rows } = await client.query<{ blocks: string[] }>(
    `SELECT ARRAY(SELECT DISTINCT unnest(blocks) FROM task_description_change
                   WHERE task_id = $1 AND revision > $2) AS blocks`,
    [taskId, after],
  );
  return rows[0]!.blocks;
}

export type DescriptionHead = {
  revision: number;
  stateRevision: number | null;
  text: string;
};

/**
 * Locks the description against other changes, and makes its head for the first one. Needs a lock on
 * the row of the task, which keeps the text there as it is while there is no head.
 */
export async function lockDescription(
  client: PoolClient,
  taskId: string,
): Promise<DescriptionHead> {
  await client.query(
    `INSERT INTO task_description_head (task_id, workspace_id, text)
     SELECT id, workspace_id, description FROM task WHERE id = $1
     ON CONFLICT (task_id) DO NOTHING`,
    [taskId],
  );
  const { rows } = await client.query<DescriptionHead>(
    `SELECT revision, state_revision AS "stateRevision", text
       FROM task_description_head WHERE task_id = $1 FOR UPDATE`,
    [taskId],
  );
  return rows[0]!;
}

/** The description has a checkpoint of this revision from now on. Needs the lock of its head. */
export async function insertCheckpoint(
  client: PoolClient,
  taskId: string,
  revision: number,
  state: Uint8Array,
): Promise<void> {
  await client.query(
    `INSERT INTO task_description_state (task_id, workspace_id, revision, format, state)
     SELECT task_id, workspace_id, $2::integer, $3::integer, $4::bytea
       FROM task_description_head WHERE task_id = $1`,
    [taskId, revision, FORMAT_VERSION, state],
  );
  await client.query(
    "UPDATE task_description_head SET state_revision = $2 WHERE task_id = $1",
    [taskId, revision],
  );
}

/**
 * Adds a change with its actor and the text it leads to as the next revision, and returns that.
 * Needs the lock of the head and a checkpoint. Bringing app.task up to it is left to the caller.
 */
export async function insertChange(
  client: PoolClient,
  actor: Actor,
  taskId: string,
  change: StoredChange,
  text: string,
): Promise<number> {
  await client.query(
    `UPDATE task_description_head
        SET revision = revision + 1, text = $2,
            person_changed_at = CASE WHEN $3 THEN clock_timestamp() ELSE person_changed_at END
      WHERE task_id = $1`,
    [taskId, text, actor.tokenId === undefined],
  );
  await client.query(
    `INSERT INTO task_description_change
       (task_id, workspace_id, revision, yjs_update, blocks, created_by, created_by_token)
     SELECT task_id, workspace_id, revision, $2::bytea, $3::text[], $4::uuid, $5::uuid
       FROM task_description_head WHERE task_id = $1`,
    [
      taskId,
      change.update,
      change.blocks,
      actor.accountId,
      actor.tokenId ?? null,
    ],
  );
  const { rows } = await client.query<{ revision: number; isDue: boolean }>(
    `SELECT h.revision,
            (SELECT count(*) >= $2 OR sum(octet_length(c.yjs_update)) >= $3
               FROM task_description_change c
              WHERE c.task_id = h.task_id AND c.revision > h.state_revision) AS "isDue"
       FROM task_description_head h WHERE h.task_id = $1`,
    [taskId, CHECKPOINT_CHANGES, CHECKPOINT_BYTES],
  );
  const { revision, isDue } = rows[0]!;
  if (isDue) await insertCheckpoint(client, taskId, revision, change.state);
  return revision;
}
