import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { UUID } from "@/lib/bases/entry";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import {
  registerContents,
  type PendingContent,
  type ReceivedContent,
} from "@/lib/files";
import { MAX_INPUT_BYTES } from "@/lib/reader/protocol";
import type { CsvDelimiter } from "../csv";
import { EXECUTION_SHOWN_SQL } from "../job";
import { isArchive } from "./archive";
import type { BaseCsvOptions } from "./csv";
import {
  lockBaseImport,
  selectBaseImportState,
  type BaseImportState,
  type StoredCsv,
} from "./index";
import { enqueueBaseImport } from "./job";
import { MAX_BASE_FILE_BYTES, type BaseImportFormat } from "./rules";

/**
 * What goes into an import: one file, an archive or not. The app only puts its content into the storage, in the steps
 * of every upload (src/lib/files/upload.ts). The worker reads it.
 */

export type BaseUploadRefusal = {
  /** closed: a content is only taken until it is read. */
  status: "not_found" | "closed" | "too_large";
};
export type PendingBaseUpload = PendingContent & { importId: string };

type Place = { workspaceId: string; baseId: string };

async function selectUploading(
  client: PoolClient,
  importId: string,
): Promise<({ status: "ok" } & Place) | BaseUploadRefusal> {
  const { rows } = await client.query<Place & { isOpen: boolean }>(
    `SELECT workspace_id AS "workspaceId", base_id AS "baseId", status = 'uploading' AS "isOpen"
       FROM base_import WHERE id = $1`,
    [importId],
  );
  const found = rows[0];
  if (!found) return { status: "not_found" };
  if (!found.isOpen) return { status: "closed" };
  return { status: "ok", workspaceId: found.workspaceId, baseId: found.baseId };
}

/** Registers a content that is about to arrive. */
export async function beginBaseUpload(
  actor: Actor,
  importId: string,
  size: number | null = null,
): Promise<{ status: "begun"; upload: PendingBaseUpload } | BaseUploadRefusal> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const found = await selectUploading(client, importId);
    if (found.status !== "ok") return found;
    const { workspaceId, baseId } = found;
    const [storageKey] = await registerContents(
      client,
      actor,
      {
        workspaceId,
        projectId: null,
        teamspaceId: null,
        personalId: null,
        baseId,
      },
      [size],
    );
    return {
      status: "begun" as const,
      upload: { storageKey: storageKey!, importId },
    };
  });
}

/**
 * Gives the pending content to the import, in place of an earlier one. Everything is checked again, it
 * may have changed while the content arrived.
 */
export async function releaseBaseUpload(
  actor: Actor,
  { storageKey, importId }: PendingBaseUpload,
  { size, sha256 }: ReceivedContent,
): Promise<{ status: "released"; bytes: number } | BaseUploadRefusal> {
  if (
    size > MAX_INPUT_BYTES ||
    (size > MAX_BASE_FILE_BYTES && !(await isArchive({ storageKey, size })))
  ) {
    return { status: "too_large" };
  }
  return withActingAccount(actor, async (client) => {
    // One upload after the other.
    await client.query(
      "SELECT 1 FROM base_import WHERE id = $1 FOR NO KEY UPDATE",
      [importId],
    );
    const found = await selectUploading(client, importId);
    if (found.status !== "ok") return found;
    await client.query("DELETE FROM base_import_content WHERE import_id = $1", [
      importId,
    ]);
    await client.query(
      `INSERT INTO base_import_content (storage_key, import_id, workspace_id, size, sha256)
       VALUES ($1, $2, $3, $4, $5)`,
      [storageKey, importId, found.workspaceId, size, sha256],
    );
    // After the content, which tells the trigger that it stays.
    const released = await client.query(
      "DELETE FROM file_upload WHERE storage_key = $1",
      [storageKey],
    );
    if (released.rowCount !== 1) {
      throw new Error("The upload is no longer pending");
    }
    return { status: "released" as const, bytes: size };
  });
}

/** Without columns the file is only looked at. What is left out comes from the last look at it. */
export type BaseCsvRequest = {
  delimiter?: CsvDelimiter;
} & Partial<BaseCsvOptions>;
export type RequestBaseReadingResult =
  | { status: "requested"; import: BaseImportState }
  /** empty: nothing was uploaded. read: it was read already. closed: its execution has begun. */
  | { status: "not_found" | "empty" | "read" | "closed" }
  | { status: "invalid"; field: string; message: string }
  | VersionConflict;

/**
 * Ends the upload and lets the worker read it, also again when that got stuck or failed. A CSV file
 * can be read again in another way until the execution begins, what was decided about its table and
 * fields stays.
 */
export async function requestBaseReading(
  actor: Actor,
  importId: string,
  version: number,
  request?: BaseCsvRequest,
): Promise<RequestBaseReadingResult> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const refused = await lockBaseImport(client, importId, version);
    if (refused) return refused;
    const { rows } = await client.query<{
      format: BaseImportFormat;
      source: string | null;
      csv: StoredCsv | null;
      isRead: boolean;
      isClosed: boolean;
      isEmpty: boolean;
    }>(
      `SELECT i.format, i.source, i.csv, i.entry_count IS NOT NULL AS "isRead",
              ${EXECUTION_SHOWN_SQL} AS "isClosed",
              NOT EXISTS (SELECT 1 FROM base_import_content c WHERE c.import_id = i.id) AS "isEmpty"
         FROM base_import i WHERE i.id = $1`,
      [importId],
    );
    const found = rows[0]!;
    if (found.isClosed) return { status: "closed" as const };
    let csv: StoredCsv | null = null;
    if (found.format === "csv") {
      const reading = readingOf(request ?? {}, found.csv, found.source!);
      if ("status" in reading) return reading;
      csv = reading;
    } else if (request) {
      return invalid("csv", "The import takes no CSV file.");
    } else if (found.isRead) return { status: "read" as const };
    if (found.isEmpty) return { status: "empty" as const };
    await client.query("DELETE FROM base_import_item WHERE import_id = $1", [
      importId,
    ]);
    await client.query("DELETE FROM base_import_link WHERE import_id = $1", [
      importId,
    ]);
    // now() differs from the last request, so that its job ends and this one works.
    await client.query(
      `UPDATE base_import
          SET status = 'reading', error_code = NULL, error = NULL, csv = $2, structure = NULL,
              entry_count = NULL, link_count = NULL, summary = NULL, objects = NULL,
              expires_at = now() + interval '7 days'
        WHERE id = $1`,
      [importId, csv && JSON.stringify(csv)],
    );
    const state = await selectBaseImportState(client, importId);
    await enqueueBaseImport(client, actor, state);
    return { status: "requested" as const, import: state };
  });
}

const invalid = (field: string, message: string) => ({
  status: "invalid" as const,
  field,
  message,
});

/** How the file is to be read next, with what the last look at it has told. */
function readingOf(
  { columns, ...request }: BaseCsvRequest,
  before: StoredCsv | null,
  source: string,
): StoredCsv | ReturnType<typeof invalid> {
  const { delimiter } = request;
  if (!columns) {
    return { reading: null, ...(delimiter && { delimiter }) };
  }
  // Another delimiter makes other columns, about which nothing is known.
  const analysis =
    !delimiter || delimiter === before?.analysis?.delimiter
      ? before?.analysis
      : undefined;
  const decimalSeparator =
    request.decimalSeparator ?? analysis?.decimalSeparator;
  if (!decimalSeparator) {
    return invalid(
      "csv.decimalSeparator",
      "Needed as long as the file was not looked at with this delimiter.",
    );
  }
  return {
    ...(analysis && { analysis }),
    reading: {
      delimiter: delimiter ?? analysis?.delimiter,
      decimalSeparator,
      slashDates: request.slashDates ?? analysis?.slashDates,
      listSeparator: request.listSeparator ?? analysis?.listSeparator ?? ",",
      tableName: request.tableName ?? source,
      columns,
    },
  };
}
