import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { isScanEnabled } from "@/lib/clamav";
import { query, withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { enqueue } from "@/lib/jobs";
import { clientHasProjectPermission } from "@/lib/permissions";
import {
  createStorageKey,
  getStorage,
  readStorageConfig,
  StorageTooLargeError,
  type StoredFile,
} from "@/lib/storage";
import { recordFileChange } from "@/lib/sync";
import { selectFile, type StoredFileInfo } from "./index";
import {
  detectContentType,
  FILE_NAME_MAX_LENGTH,
  normalizeFileName,
  SNIFFED_BYTES,
} from "./rules";
import type { ScanJob } from "./scan";
import { FILE_WITH_VERSION } from "./shown";

/**
 * An upload runs in steps, because no transaction may stay open while the content arrives:
 * beginUpload registers it as pending, receiveUpload streams it into the storage, releaseUpload
 * makes it a version after checking everything again. Whoever does not get that far calls
 * discardUpload. If the process dies in between, cleanUpFiles does it later. Others see the version
 * once the worker has scanned it (scan.ts), or at once when the scan is turned off.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A new file in a project, or a new version of a file based on one of its versions. */
export type UploadTarget =
  | { projectId: string; name: string }
  | { fileId: string; version: number; name?: string };

export type UploadRefusal =
  | { status: "not_found" | "forbidden" }
  | { status: "invalid"; field: string; message: string }
  | VersionConflict;

/** Only the server knows it, it must not reach a client. */
export type PendingUpload = { storageKey: string; target: UploadTarget };
export type ReceivedContent = StoredFile & { contentType: string };

/** The largest file this instance accepts. */
export function maxFileBytes(): number {
  return readStorageConfig().maxFileBytes;
}

type Destination = {
  status: "ok";
  workspaceId: string;
  projectId: string;
  /** The normalized name, unset to keep the one the file has. */
  name: string | undefined;
};

/** Where the upload goes, or why it may not. */
async function findDestination(
  client: PoolClient,
  target: UploadTarget,
): Promise<Destination | UploadRefusal> {
  const name =
    target.name === undefined ? undefined : normalizeFileName(target.name);
  if (name === null) {
    return {
      status: "invalid",
      field: "name",
      message: `The name is empty, longer than ${FILE_NAME_MAX_LENGTH} characters or holds a slash, backslash or control character.`,
    };
  }
  const isNew = "projectId" in target;
  const id = isNew ? target.projectId : target.fileId;
  if (!UUID.test(id)) return { status: "not_found" };
  const found = await client.query<{
    workspaceId: string;
    projectId: string;
    version: number | null;
  }>(
    isNew
      ? `SELECT workspace_id AS "workspaceId", id AS "projectId", NULL AS version FROM project WHERE id = $1`
      : `SELECT f.workspace_id AS "workspaceId", f.project_id AS "projectId", v.number AS version
           FROM ${FILE_WITH_VERSION} WHERE f.id = $1`,
    [id],
  );
  const place = found.rows[0];
  if (!place) return { status: "not_found" };
  const { workspaceId, projectId, version } = place;
  if (!(await clientHasProjectPermission(client, projectId, "project.edit"))) {
    return { status: "forbidden" };
  }
  if (!isNew && version !== null && version !== target.version) {
    return { status: "version_conflict", currentVersion: version };
  }
  return { status: "ok", workspaceId, projectId, name };
}

/** Registers a pending upload if the actor may make it, so that its content leaves a trace. */
export function beginUpload(
  actor: Actor,
  target: UploadTarget,
): Promise<{ status: "begun"; upload: PendingUpload } | UploadRefusal> {
  return withActingAccount(actor, async (client) => {
    const destination = await findDestination(client, target);
    if (destination.status !== "ok") return destination;
    const storageKey = createStorageKey();
    await client.query(
      `INSERT INTO file_upload (storage_key, workspace_id, project_id, created_by, created_by_token)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        storageKey,
        destination.workspaceId,
        destination.projectId,
        actor.accountId,
        actor.tokenId ?? null,
      ],
    );
    return { status: "begun" as const, upload: { storageKey, target } };
  });
}

/** Streams the content into the storage; null when it is larger than maxFileBytes. */
export async function receiveUpload(
  { storageKey }: PendingUpload,
  source: AsyncIterable<Uint8Array>,
): Promise<ReceivedContent | null> {
  const start: Uint8Array[] = [];
  let kept = 0;
  async function* watched() {
    for await (const chunk of source) {
      if (kept < SNIFFED_BYTES) {
        const part = chunk.subarray(0, SNIFFED_BYTES - kept);
        start.push(part);
        kept += part.byteLength;
      }
      yield chunk;
    }
  }
  try {
    const stored = await getStorage().write(
      storageKey,
      watched(),
      maxFileBytes(),
    );
    return { ...stored, contentType: detectContentType(Buffer.concat(start)) };
  } catch (error) {
    if (error instanceof StorageTooLargeError) return null;
    throw error;
  }
}

export type ReleaseResult =
  { status: "released"; file: StoredFileInfo } | UploadRefusal;

/**
 * Turns the pending upload into the first or next version, whose virus scan is pending then. Rights
 * and version are checked again, they may have changed while the content arrived. A version of
 * somebody else that is still pending is no conflict, that would tell of it: both get their number.
 * Throws when the upload is no longer pending.
 */
export function releaseUpload(
  actor: Actor,
  { storageKey, target }: PendingUpload,
  content: ReceivedContent,
): Promise<ReleaseResult> {
  return withActingAccount(actor, async (client) => {
    // Before the checks: only a query that starts afterwards sees what the wait was for. Locks
    // nothing for whoever may not edit.
    if ("fileId" in target && UUID.test(target.fileId)) {
      await client.query("SELECT 1 FROM file WHERE id = $1 FOR UPDATE", [
        target.fileId,
      ]);
    }
    const destination = await findDestination(client, target);
    if (destination.status !== "ok") return destination;
    const { workspaceId, projectId } = destination;
    const by = [actor.accountId, actor.tokenId ?? null];
    let { name } = destination;
    let fileId: string;
    let number = 1;
    if ("fileId" in target) {
      fileId = target.fileId;
      const next = await client.query<{ number: number }>(
        "SELECT app.next_file_version($1) AS number",
        [fileId],
      );
      number = next.rows[0]!.number;
      name ??= (await selectFile(client, fileId, ["name"]))!.name!;
    } else {
      fileId = randomUUID();
      await client.query(
        `INSERT INTO file
           (id, workspace_id, project_id, name, created_by, created_by_token, only_for)
         VALUES ($1, $2, $3, $4, $5, $6, $5)`,
        [fileId, workspaceId, projectId, name, ...by],
      );
    }
    await client.query(
      `INSERT INTO file_version
         (file_id, workspace_id, number, name, content_type, size, sha256, storage_key,
          created_by, created_by_token, scan_state)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending')`,
      [
        fileId,
        workspaceId,
        number,
        name,
        content.contentType,
        content.size,
        content.sha256,
        storageKey,
        ...by,
      ],
    );
    // After the version, which tells the trigger that the content stays. The cleanup may have been
    // faster, then its content is about to be deleted.
    const released = await client.query(
      "DELETE FROM file_upload WHERE storage_key = $1",
      [storageKey],
    );
    if (released.rowCount !== 1) {
      throw new Error("The upload is no longer pending");
    }
    if (isScanEnabled()) {
      const job: ScanJob = { fileId, version: number };
      await enqueue("files.scan", job, { client });
    } else {
      await client.query("SELECT app.release_unscanned_file($1, $2)", [
        fileId,
        number,
      ]);
    }
    const file = (await selectFile(client, fileId)) as StoredFileInfo;
    await recordFileChange(client, { fileId, version: number });
    return { status: "released" as const, file };
  });
}

/**
 * Takes a pending upload back with its content. Harmless for one that was released: it is not
 * pending any more, and then nothing happens.
 */
export async function discardUpload(
  actor: Actor,
  { storageKey }: PendingUpload,
): Promise<void> {
  const discarded = await withActingAccount(actor, (client) =>
    client.query("DELETE FROM file_upload WHERE storage_key = $1", [
      storageKey,
    ]),
  );
  if (discarded.rowCount !== 1) return;
  await getStorage().delete(storageKey);
  // Last: until here the entry leads the worker to the content.
  await query("DELETE FROM file_removal WHERE storage_key = $1", [storageKey]);
}
