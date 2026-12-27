import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { getStorage } from "@/lib/storage";
import { FILE_WITH_VERSION, seesPastSql, versionGuest } from "./shown";
import {
  beginUpload,
  discardUpload,
  receiveUpload,
  releaseUpload,
  type PendingUpload,
  type ReceivedContent,
  type ReleaseResult,
  type UploadRefusal,
} from "./upload";

/** The versions of a file. Earlier ones are only for who may edit in its place. */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FileVersion = {
  number: number;
  /** Calendar date in UTC. */
  on: string;
  // Who worked when is only shown with project.history, null without it.
  at: string | null;
  by: { id: string; name: string } | null;
  byToken: string | null;
  /** See StoredFileInfo.createdByGuest. */
  byGuest: string | null;
  /** The one that the actor gets. */
  isCurrent: boolean;
};

/** The newest first. Empty when the actor does not see the file. */
export function listFileVersions(
  actor: Actor,
  fileId: string,
): Promise<FileVersion[]> {
  if (!UUID.test(fileId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    // shortcut: only the newest 50; page them once files have more.
    const { rows } = await client.query<FileVersion>(
      `SELECT x.number, to_char(x.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "on",
              CASE WHEN h.sees THEN
                to_char(x.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END AS "at",
              CASE WHEN h.sees THEN (SELECT json_build_object('id', u.id, 'name', u.name)
                FROM auth_user u WHERE u.id = x.created_by) END AS "by",
              CASE WHEN h.sees THEN x.created_by_token END AS "byToken",
              CASE WHEN h.sees THEN ${versionGuest("x")} END AS "byGuest",
              x.number = v.number AS "isCurrent"
         FROM ${FILE_WITH_VERSION} JOIN file_version x ON x.file_id = f.id
        CROSS JOIN LATERAL (SELECT ${seesPastSql("x.created_at")} AS sees OFFSET 0) h
        WHERE f.id = $1 AND f.deleted_at IS NULL
          AND (x.number = v.number
            OR (x.scan_state IN ('clean', 'unscanned')
              AND app.has_place_permission(f.place_id, 'project.edit')))
        ORDER BY x.number DESC LIMIT 50`,
      [fileId],
    );
    return rows;
  });
}

export type RestoreRefusal = UploadRefusal;

/**
 * Copies the content of an earlier released version into a pending upload, which releaseUpload makes
 * the next version of the file, with a virus scan like every upload. version is the current one.
 */
export async function prepareFileRestore(
  actor: Actor,
  fileId: string,
  number: number,
  version: number,
): Promise<
  | { status: "prepared"; upload: PendingUpload; content: ReceivedContent }
  | RestoreRefusal
> {
  // Without the size: which version may be read is only known below.
  const begun = await beginUpload(actor, { fileId, version });
  if (begun.status !== "begun") return begun;
  const { upload } = begun;
  try {
    const found = await withActingAccount(actor, (client) =>
      client.query<{ key: string }>(
        `SELECT v.storage_key AS key FROM file f JOIN file_version v ON v.file_id = f.id
          WHERE f.id = $1 AND v.number = $2 AND v.number <> $3 AND f.deleted_at IS NULL
            AND v.scan_state IN ('clean', 'unscanned')
            AND app.has_place_permission(f.place_id, 'project.edit')`,
        [fileId, number, version],
      ),
    );
    const key = found.rows[0]?.key;
    const content =
      key && (await receiveUpload(upload, await getStorage().read(key)));
    if (content) return { status: "prepared", upload, content };
    await discardUpload(actor, upload);
    return content === null
      ? {
          status: "invalid",
          field: "number",
          message: "That version is larger than the limit of an upload.",
        }
      : { status: "not_found" };
  } catch (error) {
    await discardUpload(actor, upload);
    throw error;
  }
}

/** Both steps of a restore at once. */
export async function restoreFileVersion(
  actor: Actor,
  fileId: string,
  number: number,
  version: number,
): Promise<ReleaseResult> {
  const prepared = await prepareFileRestore(actor, fileId, number, version);
  if (prepared.status !== "prepared") return prepared;
  const { upload, content } = prepared;
  try {
    const result = await releaseUpload(actor, upload, content);
    if (result.status !== "released") await discardUpload(actor, upload);
    return result;
  } catch (error) {
    await discardUpload(actor, upload);
    throw error;
  }
}
