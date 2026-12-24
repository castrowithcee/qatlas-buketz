import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { DownloadableFile } from "@/lib/files";
import { enqueue } from "@/lib/jobs";
import { clientMayExportArea } from "@/lib/personal/export";
import { createStorageKey, getStorage } from "@/lib/storage";
import { instant } from "@/lib/tasks/sql";
import { safeBaseName } from "./names";
import type { PERSONAL_EXPORT_STATUSES } from "./personal-export-rules";

/**
 * The export of the own personal area with its projects, made by the worker: one per account and
 * workspace, to be fetched for a day. Every operation is about the area of the actor, and asks anew
 * whether it may still have it. To everybody else there is none, without a difference.
 */

/** Runs apart from the other jobs, because a large area takes hours. */
export const PERSONAL_EXPORT_JOB = "personal-exports.run";
const ATTEMPTS = 3;

export type PersonalExportJob = {
  /** With its token, whose end also ends the export. */
  actor: Actor;
  workspaceId: string;
  exportId: string;
};

export type PersonalExport = {
  /** pending: waits for the worker or is being made. */
  status: (typeof PERSONAL_EXPORT_STATUSES)[number];
  createdAt: string;
  finishedAt: string | null;
  /** Until when it can be fetched, and its size in bytes. Both null unless it is ready. */
  expiresAt: string | null;
  size: number | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A worker that died in its last attempt leaves the row pending without a job. The first minute is
// for an export that began at this moment: its job may not be visible yet.
const IS_RUNNING = `(e.status = 'pending' AND (e.created_at > now() - interval '1 minute' OR EXISTS (
  SELECT 1 FROM job j WHERE j.type = '${PERSONAL_EXPORT_JOB}' AND j.status IN ('queued', 'running')
     AND j.payload ->> 'exportId' = e.id::text)))`;
const COLUMNS = `CASE WHEN e.status = 'pending' AND NOT ${IS_RUNNING} THEN 'failed' ELSE e.status END AS status,
  ${instant("e.created_at")} AS "createdAt", ${instant("e.finished_at")} AS "finishedAt",
  CASE WHEN e.status = 'ready' THEN ${instant("e.expires_at")} END AS "expiresAt",
  e.size::double precision AS size`;
const FOUND = "e.workspace_id = $1 AND e.expires_at > now()";

/** Null when there is none, its time is over or the actor has no area here that it may export. */
export async function getPersonalExport(
  actor: Actor,
  workspaceId: string,
): Promise<PersonalExport | null> {
  if (!UUID.test(workspaceId)) return null;
  return withActingAccount(actor, async (client) => {
    if (!(await clientMayExportArea(client, workspaceId))) return null;
    const { rows } = await client.query<PersonalExport>(
      `SELECT ${COLUMNS} FROM personal_export e WHERE ${FOUND}`,
      [workspaceId],
    );
    return rows[0] ?? null;
  });
}

export type StartPersonalExportResult =
  | { status: "started"; export: PersonalExport }
  /** The one before is not over yet. */
  | { status: "running" }
  | { status: "not_found" };

/** Starts an export. A former one goes with its archive, unless it is still being made. */
export async function startPersonalExport(
  actor: Actor,
  workspaceId: string,
): Promise<StartPersonalExportResult> {
  if (!UUID.test(workspaceId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    if (!(await clientMayExportArea(client, workspaceId))) {
      return { status: "not_found" as const };
    }
    const { rows } = await client.query<PersonalExport & { id: string }>(
      `INSERT INTO personal_export AS e (workspace_id, account_id, storage_key) VALUES ($1, $2, $3)
       ON CONFLICT (workspace_id, account_id) DO UPDATE
         SET id = excluded.id, status = excluded.status, storage_key = excluded.storage_key, size = NULL,
             created_at = excluded.created_at, finished_at = NULL, expires_at = excluded.expires_at
       WHERE NOT ${IS_RUNNING}
       RETURNING e.id, ${COLUMNS}`,
      [workspaceId, actor.accountId, createStorageKey()],
    );
    if (!rows[0]) return { status: "running" as const };
    const { id, ...started } = rows[0];
    const job: PersonalExportJob = { actor, workspaceId, exportId: id };
    await enqueue(PERSONAL_EXPORT_JOB, job, { client, maxAttempts: ATTEMPTS });
    return { status: "started" as const, export: started };
  });
}

/**
 * Deletes the export with its archive, also one that is still being made. False when there is none.
 */
export async function discardPersonalExport(
  actor: Actor,
  workspaceId: string,
): Promise<boolean> {
  if (!UUID.test(workspaceId)) return false;
  return withActingAccount(actor, async (client) => {
    if (!(await clientMayExportArea(client, workspaceId))) return false;
    // A trigger puts the archive on the list of what the worker removes from the storage.
    const { rowCount } = await client.query(
      `DELETE FROM personal_export e WHERE ${FOUND}`,
      [workspaceId],
    );
    return rowCount === 1;
  });
}

/** The archive for a download. Null unless there is one that is ready. */
export async function getPersonalExportDownload(
  actor: Actor,
  workspaceId: string,
): Promise<{ id: string; file: Omit<DownloadableFile, "version"> } | null> {
  if (!UUID.test(workspaceId)) return null;
  const found = await withActingAccount(actor, async (client) => {
    if (!(await clientMayExportArea(client, workspaceId))) return null;
    const { rows } = await client.query<{
      id: string;
      key: string;
      size: number;
      workspace: string;
    }>(
      `SELECT e.id, e.storage_key AS key, e.size::double precision AS size, w.name AS workspace
         FROM personal_export e JOIN workspace w ON w.id = e.workspace_id
        WHERE ${FOUND} AND e.status = 'ready'`,
      [workspaceId],
    );
    return rows[0];
  });
  // A backup leaves the archive out, so after a restore there may be a row without it.
  if (!found || !(await getStorage().stat(found.key))) return null;
  const { id, key, size, workspace } = found;
  return {
    id,
    file: {
      name: `Persönlicher Bereich - ${safeBaseName(workspace, "Workspace")}.zip`,
      contentType: "application/zip",
      size,
      open: (range) => getStorage().read(key, range),
    },
  };
}
