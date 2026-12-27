import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import {
  registerContents,
  type PendingContent,
  type ReceivedContent,
} from "@/lib/files";
import { UUID } from "@/lib/pages/read";
import { MAX_INPUT_BYTES } from "@/lib/reader/protocol";
import { normalizePath } from "./collection";
import {
  lockPageImport,
  selectPageImportState,
  type PageImportState,
} from "./index";
import { enqueuePageImport } from "./job";
import { MAX_IMPORT_BYTES, MAX_IMPORT_FILES } from "./rules";

/**
 * What goes into an import: an archive, or files one by one. The app only puts the contents into
 * the storage, in the steps of every upload (src/lib/files/upload.ts). It opens none of them.
 */

export type ImportUploadRefusal = {
  status:
    /** Contents are only taken until they are read. */
    | "not_found"
    | "closed"
    /** An archive beside files. */
    | "mixed"
    | "too_large"
    | "too_many"
    | "unsafe_path";
};

/** The path is null for an archive. */
export type PendingImportUpload = PendingContent & {
  importId: string;
  path: string | null;
};

type Uploaded = { files: number; bytes: number };

/** What the import holds beside the content of the path, or why it takes no such content. */
async function checkUpload(
  client: PoolClient,
  importId: string,
  path: string | null,
): Promise<({ status: "ok" } & Uploaded) | ImportUploadRefusal> {
  const { rows } = await client.query<{
    isOpen: boolean;
    mixed: boolean;
    files: number;
    bytes: number;
  }>(
    `SELECT i.status = 'uploading' AS "isOpen", c.mixed, c.files, c.bytes
       FROM page_import i CROSS JOIN LATERAL (
         SELECT count(*)::integer AS files, COALESCE(sum(x.size), 0)::float8 AS bytes,
                COALESCE(bool_or((x.path IS NULL) <> ($2::text IS NULL)), false) AS mixed
           FROM page_import_content x
          WHERE x.import_id = i.id AND x.path IS DISTINCT FROM $2::text) c
      WHERE i.id = $1`,
    [importId, path],
  );
  const found = rows[0];
  if (!found) return { status: "not_found" };
  if (!found.isOpen) return { status: "closed" };
  if (found.mixed) return { status: "mixed" };
  if (found.files >= MAX_IMPORT_FILES) return { status: "too_many" };
  return { status: "ok", files: found.files, bytes: found.bytes };
}

/** Registers a content that is about to arrive, for the path it has in the source. */
export async function beginImportUpload(
  actor: Actor,
  importId: string,
  path: string | null,
  size: number | null = null,
): Promise<
  { status: "begun"; upload: PendingImportUpload } | ImportUploadRefusal
> {
  if (!UUID.test(importId)) return { status: "not_found" };
  const normalized = path === null ? null : normalizePath(path);
  if (path !== null && normalized === null) return { status: "unsafe_path" };
  return withActingAccount(actor, async (client) => {
    const checked = await checkUpload(client, importId, normalized);
    if (checked.status !== "ok") return checked;
    const [storageKey] = await registerContents(
      client,
      actor,
      await selectUploadPlace(client, importId),
      [size],
    );
    return {
      status: "begun" as const,
      upload: { storageKey: storageKey!, importId, path: normalized },
    };
  });
}

/** Of the import in the form that pending uploads have. */
export async function selectUploadPlace(client: PoolClient, importId: string) {
  const { rows } = await client.query<Parameters<typeof registerContents>[2]>(
    `SELECT i.workspace_id AS "workspaceId", p.project_id AS "projectId",
            p.teamspace_id AS "teamspaceId"
       FROM page_import i JOIN place p ON p.id = i.place_id WHERE i.id = $1`,
    [importId],
  );
  return rows[0]!;
}

/**
 * Gives the pending content to the import, in place of an earlier one with this path. Everything is
 * checked again, it may have changed while the content arrived.
 */
export function releaseImportUpload(
  actor: Actor,
  { storageKey, importId, path }: PendingImportUpload,
  { size, sha256 }: ReceivedContent,
): Promise<{ status: "released"; uploaded: Uploaded } | ImportUploadRefusal> {
  return withActingAccount(actor, async (client) => {
    // One upload after the other, so that the limits hold.
    await client.query(
      "SELECT 1 FROM page_import WHERE id = $1 FOR NO KEY UPDATE",
      [importId],
    );
    const checked = await checkUpload(client, importId, path);
    if (checked.status !== "ok") return checked;
    const bytes = checked.bytes + size;
    if (bytes > (path === null ? MAX_INPUT_BYTES : MAX_IMPORT_BYTES)) {
      return { status: "too_large" as const };
    }
    await client.query(
      "DELETE FROM page_import_content WHERE import_id = $1 AND path IS NOT DISTINCT FROM $2::text",
      [importId, path],
    );
    await client.query(
      `INSERT INTO page_import_content (storage_key, import_id, workspace_id, path, size, sha256)
       SELECT $2, id, workspace_id, $3, $4, $5 FROM page_import WHERE id = $1`,
      [importId, storageKey, path, size, sha256],
    );
    // After the content, which tells the trigger that it stays.
    const released = await client.query(
      "DELETE FROM file_upload WHERE storage_key = $1",
      [storageKey],
    );
    if (released.rowCount !== 1) {
      throw new Error("The upload is no longer pending");
    }
    return {
      status: "released" as const,
      uploaded: { files: checked.files + 1, bytes },
    };
  });
}

export type RequestReadingResult =
  | { status: "requested"; import: PageImportState }
  /** empty: nothing was uploaded. read: it was read already. */
  | { status: "not_found" | "empty" | "read" }
  | VersionConflict;

/** Ends the upload and lets the worker read it, also again when that got stuck or failed. */
export async function requestReading(
  actor: Actor,
  importId: string,
  version: number,
): Promise<RequestReadingResult> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const refused = await lockPageImport(client, importId, version);
    if (refused) return refused;
    const { rows } = await client.query<{ isEmpty: boolean; isRead: boolean }>(
      `SELECT i.page_count IS NOT NULL AS "isRead",
              NOT EXISTS (SELECT 1 FROM page_import_content c WHERE c.import_id = i.id) AS "isEmpty"
         FROM page_import i WHERE i.id = $1`,
      [importId],
    );
    if (rows[0]!.isRead) return { status: "read" as const };
    if (rows[0]!.isEmpty) return { status: "empty" as const };
    // now() differs from the last request, so that its job ends and this one works.
    await client.query(
      `UPDATE page_import
          SET status = 'reading', error_code = NULL, expires_at = now() + interval '7 days'
        WHERE id = $1`,
      [importId],
    );
    const state = await selectPageImportState(client, importId);
    await enqueuePageImport(client, actor, state);
    return { status: "requested" as const, import: state };
  });
}
