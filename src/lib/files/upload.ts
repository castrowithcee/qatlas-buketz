import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { isScanEnabled } from "@/lib/clamav";
import { query, withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { enqueue } from "@/lib/jobs";
import { clientHasPlacePermission, type PlaceKind } from "@/lib/permissions";
import { lockPlaces } from "@/lib/places/target";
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
 * discardUpload. If the process dies in between, cleanUpFiles does it later. The first and the last
 * step throw a StorageLimitError when the workspace takes no more contents. Others see the version
 * once the worker has scanned it (scan.ts), or at once when the scan is turned off.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A new file in a place, there in a folder or at the top, or a new version of a file based on one of
 * its versions.
 */
export type UploadTarget =
  | { projectId: string; name: string; folderId?: string }
  | { teamspaceId: string; name: string; folderId?: string }
  | { personalId: string; name: string; folderId?: string }
  | { baseId: string; name: string; folderId?: string }
  | { fileId: string; version: number; name?: string };

export type UploadRefusal =
  /** archived: an archived teamspace or base takes no file. */
  | { status: "not_found" | "forbidden" | "archived" }
  | { status: "invalid"; field: string; message: string }
  | VersionConflict;

/** Only the server knows it, it must not reach a client. */
export type PendingContent = { storageKey: string };
export type PendingUpload = PendingContent & {
  target: UploadTarget;
  /** Of a new file that something names already. Never one that a client chose. */
  newFileId?: string;
};
export type ReceivedContent = StoredFile & { contentType: string };

/** The largest file this instance accepts. */
export function maxFileBytes(): number {
  return readStorageConfig().maxFileBytes;
}

/** One of the four ids is set. */
type ContentPlace = {
  workspaceId: string;
  projectId: string | null;
  teamspaceId: string | null;
  personalId: string | null;
  baseId?: string | null;
};
const placeOf = ({
  projectId,
  teamspaceId,
  personalId,
  baseId,
}: ContentPlace) => (projectId ?? teamspaceId ?? personalId ?? baseId)!;

type Destination = ContentPlace & {
  status: "ok";
  /** The normalized name, unset to keep the one the file has. */
  name: string | undefined;
};

/** What the target names: a file, or the place of a new one. */
function namedBy(target: UploadTarget): ["file" | PlaceKind, string] {
  if ("fileId" in target) return ["file", target.fileId];
  if ("projectId" in target) return ["project", target.projectId];
  if ("teamspaceId" in target) return ["teamspace", target.teamspaceId];
  return "personalId" in target
    ? ["personal", target.personalId]
    : ["base", target.baseId];
}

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
  const [named, id] = namedBy(target);
  if (!UUID.test(id)) return { status: "not_found" };
  const { rows } = await client.query<
    ContentPlace & { kind: PlaceKind; version: number | null }
  >(
    `SELECT p.kind, p.workspace_id AS "workspaceId", p.project_id AS "projectId",
            p.teamspace_id AS "teamspaceId", p.personal_id AS "personalId", p.base_id AS "baseId",
            ${named === "file" ? "v.number" : "NULL"} AS version
       FROM ${
         named === "file"
           ? `(${FILE_WITH_VERSION}) JOIN place p ON p.id = f.place_id WHERE f.id = $1`
           : `place p WHERE p.id = $1 AND p.kind = '${named}'`
       }`,
    [id],
  );
  if (!rows[0]) return { status: "not_found" };
  const { kind, version, ...place } = rows[0];
  if (
    !(await clientHasPlacePermission(
      client,
      kind,
      placeOf(place),
      "project.edit",
    ))
  ) {
    return { status: "forbidden" };
  }
  if (kind === "teamspace" || kind === "base") {
    const open = await client.query<{ open: boolean }>(
      "SELECT app.place_takes_files($1) AS open",
      [placeOf(place)],
    );
    if (!open.rows[0]!.open) return { status: "archived" };
  }
  if ("fileId" in target && version !== null && version !== target.version) {
    return { status: "version_conflict", currentVersion: version };
  }
  return { status: "ok", ...place, name };
}

/**
 * The folder if it lies in the place, else null. The lock keeps it there until the end of the
 * transaction, the places come first (app.lock_places).
 */
async function selectUploadFolder(
  client: PoolClient,
  place: ContentPlace,
  folderId: string | undefined,
  { lock }: { lock: boolean },
): Promise<string | null> {
  if (folderId === undefined || !UUID.test(folderId)) return null;
  const placeId = placeOf(place);
  if (lock) await lockPlaces(client, [placeId]);
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM file_folder WHERE id = $1 AND place_id = $2 ${lock ? "FOR KEY SHARE" : ""}`,
    [folderId, placeId],
  );
  return rows[0]?.id ?? null;
}

type UploadPlace = ContentPlace & {
  /** Of a new version, whose upload changes the place with the file. */
  fileId?: string;
};

/** A place that the actor sees, in the form that pending uploads have. */
export async function selectContentPlace(
  client: PoolClient,
  place: string | { workspaceId: string },
): Promise<ContentPlace> {
  if (typeof place !== "string") {
    const { workspaceId } = place;
    const none = { projectId: null, teamspaceId: null, personalId: null };
    return { workspaceId, ...none, baseId: null };
  }
  const { rows } = await client.query<ContentPlace>(
    `SELECT workspace_id AS "workspaceId", CASE WHEN kind = 'project' THEN id END AS "projectId",
            CASE WHEN kind = 'teamspace' THEN id END AS "teamspaceId",
            CASE WHEN kind = 'personal' THEN id END AS "personalId",
            CASE WHEN kind = 'base' THEN id END AS "baseId"
       FROM place WHERE id = $1`,
    [place],
  );
  return rows[0]!;
}

/**
 * Registers contents that are about to be written, so that they leave a trace, and returns their
 * storage keys. What becomes of them takes the entry away in its transaction. sizes has one for each
 * of them, null when it is not known yet. Fails when the workspace has no room for them, which its
 * transaction throws as a StorageLimitError.
 */
export async function registerContents(
  client: PoolClient,
  actor: Actor,
  place: UploadPlace,
  sizes: (number | null)[],
): Promise<string[]> {
  const keys = sizes.map(createStorageKey);
  await insertUploads(client, actor, place, keys, sizes);
  return keys;
}

/**
 * The same for contents that lie in the storage already and shall become versions of files. They
 * count there, so they need no room.
 */
export const registerKeys = (
  client: PoolClient,
  actor: Actor,
  place: UploadPlace,
  keys: string[],
): Promise<void> =>
  insertUploads(
    client,
    actor,
    place,
    keys,
    keys.map(() => 0),
  );

async function insertUploads(
  client: PoolClient,
  actor: Actor,
  place: UploadPlace,
  keys: string[],
  sizes: (number | null)[],
): Promise<void> {
  await client.query(
    `INSERT INTO file_upload
       (storage_key, workspace_id, project_id, teamspace_id, personal_id, created_by, created_by_token,
        file_id, base_id, expected_size)
     SELECT r.key, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::uuid, $8::uuid, $9::uuid, r.size
       FROM unnest($1::text[], $10::bigint[]) AS r (key, size)`,
    [
      keys,
      place.workspaceId,
      place.projectId,
      place.teamspaceId,
      place.personalId,
      actor.accountId,
      actor.tokenId ?? null,
      place.fileId ?? null,
      place.baseId ?? null,
      sizes,
    ],
  );
}

/** Registers a pending upload if the actor may make it. size as far as it is known already. */
export function beginUpload(
  actor: Actor,
  target: UploadTarget,
  size: number | null = null,
): Promise<{ status: "begun"; upload: PendingUpload } | UploadRefusal> {
  return withActingAccount(actor, async (client) => {
    const destination = await findDestination(client, target);
    if (destination.status !== "ok") return destination;
    if (
      "folderId" in target &&
      target.folderId !== undefined &&
      !(await selectUploadFolder(client, destination, target.folderId, {
        lock: false,
      }))
    ) {
      return {
        status: "invalid" as const,
        field: "folder",
        message: "Not a folder of this place.",
      };
    }
    const fileId = "fileId" in target ? target.fileId : undefined;
    const place = { ...destination, fileId };
    const [storageKey] = await registerContents(client, actor, place, [size]);
    return {
      status: "begun" as const,
      upload: { storageKey: storageKey!, target },
    };
  });
}

/** Streams the content into the storage; null when it is larger than maxFileBytes. */
export async function receiveUpload(
  { storageKey }: PendingContent,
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
  { storageKey, target, newFileId = randomUUID() }: PendingUpload,
  content: ReceivedContent,
): Promise<ReleaseResult> {
  return withActingAccount(actor, async (client) => {
    // Before the checks: only a query that starts afterwards sees what the wait was for. Locks
    // nothing for whoever may not edit.
    if ("fileId" in target && UUID.test(target.fileId)) {
      // The place before the file, the order in which its deletion locks them.
      await client.query(
        `SELECT app.place_takes_files(place_id) FROM file
          WHERE id = $1 AND COALESCE(teamspace_id, base_id) IS NOT NULL`,
        [target.fileId],
      );
      await client.query("SELECT 1 FROM file WHERE id = $1 FOR UPDATE", [
        target.fileId,
      ]);
    }
    const destination = await findDestination(client, target);
    if (destination.status !== "ok") return destination;
    const { workspaceId, projectId, teamspaceId, personalId, baseId } =
      destination;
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
      // Gone or elsewhere by now: then the file lies at the top of the place.
      const folderId = await selectUploadFolder(
        client,
        destination,
        target.folderId,
        { lock: true },
      );
      fileId = newFileId;
      await client.query(
        `INSERT INTO file
           (id, workspace_id, project_id, teamspace_id, personal_id, base_id, name, created_by,
            created_by_token, only_for, folder_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $8, $10)`,
        [
          fileId,
          workspaceId,
          projectId,
          teamspaceId,
          personalId,
          baseId,
          name,
          ...by,
          folderId,
        ],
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
    await scanSoon(client, { fileId, version: number });
    const file = (await selectFile(client, fileId)) as StoredFileInfo;
    await recordFileChange(client, { fileId, version: number });
    return { status: "released" as const, file };
  });
}

/** Has the worker scan a new version, or releases it at once when the scan is turned off. */
export async function scanSoon(
  client: PoolClient,
  job: ScanJob,
): Promise<void> {
  if (isScanEnabled()) {
    await enqueue("files.scan", job, { client });
  } else {
    await client.query("SELECT app.release_unscanned_file($1, $2)", [
      job.fileId,
      job.version,
    ]);
  }
}

/**
 * Takes a pending upload back with its content. Harmless for one that was released: it is not
 * pending any more, and then nothing happens.
 */
export const discardUpload = (
  actor: Actor,
  { storageKey }: PendingContent,
): Promise<void> => discardContents(actor, [storageKey]);

/** The same for several contents. */
export async function discardContents(
  actor: Actor,
  keys: string[],
): Promise<void> {
  const { rows } = await withActingAccount(actor, (client) =>
    client.query<{ key: string }>(
      "DELETE FROM file_upload WHERE storage_key = ANY ($1::text[]) RETURNING storage_key AS key",
      [keys],
    ),
  );
  for (const { key } of rows) {
    await getStorage().delete(key);
    // Last: until here the entry leads the worker to the content.
    await query("DELETE FROM file_removal WHERE storage_key = $1", [key]);
  }
}
