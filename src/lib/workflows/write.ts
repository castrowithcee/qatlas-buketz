import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { InvalidAutomation, Place } from "@/lib/automations/check";
import { isId, MAX_AUTOMATIONS } from "@/lib/automations/rules";
import type { Actor } from "@/lib/auth/actor";
import { changingBase, type Protected } from "@/lib/bases/shared";
import {
  clientHasPlacePermission,
  clientMayAutomate,
  type PlaceKind,
} from "@/lib/permissions";
import type { Workflow } from "./schema";

/**
 * The rows of workflows, for the operations here and for those of rules in lib/automations. Every function runs within
 * the transaction of its operation, after refuseWorkflows.
 *
 * The published workflow is what runs. The database derives from it what sets it off, notes who published it and keeps
 * what was published before, see app.note_publication.
 */

export type WorkflowRefusal = { status: "not_found" | "forbidden" };

/** Why the actor may not read or change the workflows of the place, null when it may. */
export async function refuseWorkflows(
  client: PoolClient,
  kind: PlaceKind,
  placeId: string,
  access: "read" | "write",
): Promise<WorkflowRefusal | null> {
  const may = (permission: "project.view" | "project.manage") =>
    clientHasPlacePermission(client, kind, placeId, permission);
  if (!isId(placeId) || !(await may("project.view"))) {
    return { status: "not_found" };
  }
  if (
    !(await may("project.manage")) ||
    (access === "write" && !(await clientMayAutomate(client)))
  ) {
    return { status: "forbidden" };
  }
  // Before what the workflow names is checked, which would only tell that it cannot act.
  if (access === "write" && kind === "base") {
    await client.query("SELECT app.check_base_writable($1)", [placeId]);
  }
  return null;
}

export const selectPlace = async (
  client: PoolClient,
  placeId: string,
): Promise<Place> =>
  (
    await client.query<Place>(
      `SELECT id AS "placeId", workspace_id AS "workspaceId" FROM place WHERE id = $1`,
      [placeId],
    )
  ).rows[0]!;

/** Turns a second workflow for a button, which the database refuses, into an answer about the trigger. */
export async function writingWorkflow<T>(
  actor: Actor,
  work: (client: PoolClient) => Promise<T>,
): Promise<T | InvalidAutomation | Protected> {
  try {
    return await changingBase(actor, work);
  } catch (error) {
    const { code, constraint } = error as {
      code?: string;
      constraint?: string;
    };
    if (code !== "23505" || constraint !== "automation_button_idx") throw error;
    return {
      status: "invalid",
      field: "trigger",
      message: "The button has a rule already.",
    };
  }
}

/** Whether the place has as many as it takes. Until the end nobody else adds one. */
export async function isFull(
  client: PoolClient,
  placeId: string,
): Promise<boolean> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `automations:${placeId.toLowerCase()}`,
  ]);
  const { rows } = await client.query<{ count: number }>(
    "SELECT count(*)::integer AS count FROM automation WHERE place_id = $1",
    [placeId],
  );
  return rows[0]!.count >= MAX_AUTOMATIONS;
}

/** Adds a workflow that runs unless it is not active, or one that is only a draft. Returns its id. */
export async function insertWorkflow(
  client: PoolClient,
  actor: Actor,
  { placeId, workspaceId }: Place,
  its: { name?: string; draft?: Workflow | null } & (
    | { published: Workflow; active?: boolean }
    | { published?: null; draft: Workflow }
  ),
): Promise<string> {
  const id = randomUUID();
  const { published = null, draft = null } = its;
  const isActive = published !== null && !("active" in its && !its.active);
  await client.query(
    `INSERT INTO automation (id, workspace_id, place_id, account_id, name, published, draft, paused_at, pause_reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN NOT $8 THEN now() END,
             CASE WHEN NOT $8 THEN 'manual' END)`,
    [
      id,
      workspaceId,
      placeId,
      actor.accountId,
      its.name ?? "",
      published && JSON.stringify(published),
      draft && JSON.stringify(draft),
      isActive,
    ],
  );
  return id;
}

export type WorkflowChange = {
  name?: string | undefined;
  draft?: Workflow | undefined;
  /** Takes the place of what runs, and of the draft. */
  published?: Workflow | undefined;
  active?: boolean | undefined;
};

/** The first step without what only shows it, to tell whether something else sets the workflow off. */
const SETS_OFF = (workflow: string) =>
  `((${workflow}) #> '{steps,0}') - 'id' - 'position'`;

/**
 * Writes what is given to a locked workflow. A change of what runs, or of whether it runs, makes it act for the acting
 * account, drops what still waits and, unless the same sets it off for the same account, leaves out dates from before.
 * A name or draft changes nothing of that.
 */
export async function updateWorkflow(
  client: PoolClient,
  actor: Actor,
  id: string,
  { name, draft, published, active }: WorkflowChange,
): Promise<void> {
  const takesOver = published !== undefined || active !== undefined;
  const before = await client.query<{ version: number }>(
    "SELECT version FROM automation WHERE id = $1",
    [id],
  );
  const { rows } = await client.query<{ version: number; active: boolean }>(
    `UPDATE automation a
        SET name = COALESCE($3, a.name),
            published = COALESCE($4::jsonb, a.published),
            draft = CASE WHEN $4::jsonb IS NOT NULL THEN NULL
                         WHEN $5::jsonb IS NOT NULL THEN NULLIF($5::jsonb, a.published) ELSE a.draft END,
            account_id = CASE WHEN $7 THEN $2 ELSE a.account_id END,
            paused_at = CASE WHEN $6::boolean IS NULL THEN a.paused_at
                             WHEN NOT $6 THEN COALESCE(a.paused_at, now()) END,
            pause_reason = CASE WHEN $6::boolean IS NULL THEN a.pause_reason WHEN NOT $6 THEN 'manual' END,
            active_since = CASE WHEN NOT $7 OR a.paused_at IS NULL AND a.account_id = $2
                AND ${SETS_OFF("a.published")} = ${SETS_OFF("COALESCE($4::jsonb, a.published)")}
              THEN a.active_since ELSE now() END
      WHERE a.id = $1
     RETURNING a.version, a.paused_at IS NULL AS active`,
    [
      id,
      actor.accountId,
      name ?? null,
      published ? JSON.stringify(published) : null,
      draft ? JSON.stringify(draft) : null,
      active ?? null,
      takesOver,
    ],
  );
  if (takesOver && rows[0]!.version !== before.rows[0]!.version) {
    await dropWaiting(client, id, rows[0]!.active ? "changed" : "paused");
  }
}

const dropWaiting = (client: PoolClient, id: string, reason: string) =>
  client.query(
    `UPDATE automation_run SET status = 'canceled', reason = $2, finished_at = now()
      WHERE automation_id = $1 AND status = 'waiting'`,
    [id, reason],
  );

/** Runs queries that see the workflows in the trash as well. */
export async function withWorkflowTrash<T>(
  client: PoolClient,
  work: () => Promise<T>,
): Promise<T> {
  const open = (value: "on" | "off") =>
    client.query("SELECT set_config('app.workflow_trash', $1, true)", [value]);
  await open("on");
  const result = await work();
  await open("off");
  return result;
}

/** Puts a locked workflow with its log into the trash. It is off there, and its button is free for another one. */
export async function trashWorkflow(
  client: PoolClient,
  id: string,
): Promise<void> {
  await dropWaiting(client, id, "paused");
  await withWorkflowTrash(client, () =>
    client.query(
      `UPDATE automation SET deleted_at = clock_timestamp(), paused_at = COALESCE(paused_at, now()),
              pause_reason = COALESCE(pause_reason, 'manual') WHERE id = $1`,
      [id],
    ),
  );
}
