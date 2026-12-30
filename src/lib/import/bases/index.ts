import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { UUID } from "@/lib/bases/entry";
import type { Protected } from "@/lib/bases/shared";
import { query, withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { clientHasPlacePermission } from "@/lib/permissions";
import type { SkippedRow } from "../columns";
import type { CsvDelimiter } from "../csv";
import { listSkippedRows, type ListSkippedRowsResult } from "../skipped";
import { EXECUTION_SHOWN_SQL } from "../job";
import type { BaseReconciliation } from "./count";
import type { BaseCsvOptions, CsvAnalysis } from "./csv";
import type { BaseImportSummary } from "./preview";
import {
  BASE_EXECUTION_RESULTS,
  type BaseExecutionResult,
  type BaseImportError,
  type BaseImportFormat,
  type BaseImportStatus,
} from "./rules";

export * from "./assign";
export * from "./csv";
export {
  BASE_FORMAT,
  BASE_FORMAT_VERSION,
  baseFormatSchema,
  type BaseFile,
} from "./format";
export type {
  BaseReconciliation,
  ReconciledBaseEntry,
  ReconciledBaseField,
} from "./count";
export {
  listBaseExecution,
  requestBaseExecution,
  type BaseExecutionField,
  type BaseExecutionItem,
  type BaseOverwrite,
  type RequestBaseExecutionResult,
} from "./execute";
export {
  listBaseImportFiles,
  type BaseImportFile,
  type BaseImportFilePage,
} from "./files";
export { BASE_IMPORT_JOB } from "./job";
export type {
  BaseDecision,
  BaseMappingEntry,
  InvalidBaseMapping,
} from "./mapping";
export type { BaseProblem } from "./plan";
export * from "./preview";
export {
  listAbsentBaseEntries,
  listBaseReconciliation,
  type AbsentBaseEntry,
  type AbsentBaseEntryPage,
  type BaseReconciledItem,
  type BaseReconciledItemField,
} from "./reconciliation";
export * from "./rules";
export * from "./run";
export type { StructureGap } from "./structure";
export * from "./upload";

/**
 * Imports of tables with their entries, links and files into a base. An import belongs to the actor that
 * made it, the account in person or one of its tokens, and is only reached with project.edit in its
 * base. To everybody else it does not exist, and because nobody else sees an import, it is not
 * recorded as a change of the workspace either.
 *
 * Its source, names, ids and values are foreign: no log, no error of a job and no answer to a write
 * names them.
 */

/** Where an import stands, without anything of what was uploaded. */
export type BaseImportState = {
  id: string;
  baseId: string;
  format: BaseImportFormat;
  status: BaseImportStatus;
  /** Why it failed, null otherwise. */
  errorCode: BaseImportError | null;
  /** Known once it was read. */
  tableCount: number | null;
  entryCount: number | null;
  linkCount: number | null;
  version: number;
  createdAt: string;
  /** When it is deleted unless it is executed before. */
  expiresAt: string | null;
};
export type BaseImport = BaseImportState & {
  source: string | null;
  /** Where the file is wrong, only while it failed for that. */
  error: { path: string; message: string } | null;
  /** The name and the description that the source gives the base. Null until it was read. */
  sourceBase: { name: string; description: string | null } | null;
  /** Properties of the file that this version does not know. */
  ignored: string[] | null;
  /** Properties of the format that no import takes over. Null as well for an import of an earlier release. */
  notImported: string[] | null;
  /** Null unless it is a CSV file whose columns are known. */
  csv:
    | (CsvAnalysis & {
        /** Null until it was read as entries. */
        reading: BaseCsvOptions | null;
        unmappedColumns: string[] | null;
        missingOriginId: boolean | null;
        skippedRows: number | null;
      })
    | null;
  /** Null while there is no complete preview for the current mapping. */
  summary: BaseImportSummary | null;
  /** Null until the preview is executed. */
  execution: BaseImportExecution | null;
  /** Null until the execution is over. */
  reconciliation: BaseReconciliation | null;
};
/** How far the execution is: entries by what became of them, and what it left out. */
export type BaseImportExecution = Record<
  BaseExecutionResult | "remaining" | "problems",
  number
>;
export type BaseImportField = keyof BaseImport;
/** What app.base_import.csv holds. */
export type StoredCsv = {
  /** Asked for the next look at the file. */
  delimiter?: CsvDelimiter;
  analysis?: CsvAnalysis;
  reading?: BaseCsvOptions | null;
  unmappedColumns?: string[];
  missingOriginId?: boolean;
  skipped?: SkippedRow[];
};

const instant = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const STATE_SQL: Record<keyof BaseImportState, string> = {
  id: "i.id",
  baseId: "i.base_id",
  format: "i.format",
  status: "i.status",
  errorCode: "i.error_code",
  tableCount: "jsonb_array_length(i.structure->'tables')",
  entryCount: "i.entry_count",
  linkCount: "i.link_count",
  version: "i.version",
  createdAt: instant("i.created_at"),
  expiresAt: instant("i.expires_at"),
};
const FIELD_SQL: Record<BaseImportField, string> = {
  ...STATE_SQL,
  source: "i.source",
  error: "i.error",
  sourceBase: `CASE WHEN i.structure IS NOT NULL THEN json_build_object(
    'name', i.structure->'base'->'name', 'description', i.structure->'base'->'description') END`,
  ignored: "i.structure->'ignored'",
  notImported: "i.structure->'notTaken'",
  csv: `CASE WHEN i.csv ? 'analysis' THEN (i.csv->'analysis') || jsonb_build_object(
    'reading', i.csv->'reading', 'unmappedColumns', i.csv->'unmappedColumns',
    'missingOriginId', i.csv->'missingOriginId',
    'skippedRows', jsonb_array_length(i.csv->'skipped')) END`,
  summary: "i.summary",
  execution: `CASE WHEN ${EXECUTION_SHOWN_SQL} THEN (
    SELECT json_build_object(
             'remaining', count(*) FILTER (WHERE t.step <> 'done'),
             ${BASE_EXECUTION_RESULTS.map((result) => `'${result}', count(*) FILTER (WHERE t.executed = '${result}')`).join(", ")},
             'problems', COALESCE(sum(jsonb_array_length(t.problems)), 0))
      FROM base_import_item t WHERE t.import_id = i.id) END`,
  reconciliation: "i.reconciliation",
};
const columns = (sql: Record<string, string>) =>
  Object.entries(sql)
    .map(([field, value]) => `${value} AS "${field}"`)
    .join(", ");

/** For operations with a transaction of their own. The import has to be visible. */
export async function selectBaseImportState(
  client: PoolClient,
  importId: string,
): Promise<BaseImportState> {
  const { rows } = await client.query<BaseImportState>(
    `SELECT ${columns(STATE_SQL)} FROM base_import i WHERE i.id = $1`,
    [importId],
  );
  return rows[0]!;
}

/** Locks the import for a change based on the version, or tells why it cannot be changed. */
export async function lockBaseImport(
  client: PoolClient,
  importId: string,
  version: number,
): Promise<{ status: "not_found" } | VersionConflict | null> {
  // The policy shows only what the actor may change.
  const { rows } = await client.query(
    "SELECT 1 FROM base_import WHERE id = $1",
    [importId],
  );
  return rows[0]
    ? lockVersion(client, "base_import", importId, version)
    : { status: "not_found" };
}

type BaseRefusal = { status: "not_found" | "forbidden" };

/** Why the actor may not import into the base, null when it may. */
async function baseRefusal(
  client: PoolClient,
  baseId: string,
): Promise<BaseRefusal | null> {
  const may = (permission: "project.view" | "project.edit") =>
    clientHasPlacePermission(client, "base", baseId, permission);
  if (await may("project.edit")) return null;
  return { status: (await may("project.view")) ? "forbidden" : "not_found" };
}

export type CreateBaseImportResult =
  | { status: "created"; import: BaseImportState }
  | BaseRefusal
  | { status: "archived" }
  | Protected;

/** An import that takes its content next. A file in the format of Qatlas One names its source itself. */
export function createBaseImport(
  actor: Actor,
  baseId: string,
  input: { format: "qatlas-one-base" } | { format: "csv"; source: string },
): Promise<CreateBaseImportResult> {
  return withActingAccount(actor, async (client) => {
    const refusal = await baseRefusal(client, baseId);
    if (refusal) return refusal;
    const id = randomUUID();
    const created = await client.query(
      `INSERT INTO base_import (id, workspace_id, base_id, created_by, created_by_token, format, source)
       SELECT $1::uuid, b.workspace_id, b.id, $3::uuid, $4::uuid, $5::text, $6::text
         FROM base b WHERE b.id = $2::uuid AND b.archived_at IS NULL AND app.base_refusal(b.id) IS NULL`,
      [
        id,
        baseId,
        actor.accountId,
        actor.tokenId ?? null,
        input.format,
        input.format === "csv" ? input.source : null,
      ],
    );
    if (!created.rowCount) {
      const { rows } = await client.query<{ refusal: Protected["status"] }>(
        `SELECT app.base_refusal(id) AS refusal FROM base WHERE id = $1 AND archived_at IS NULL`,
        [baseId],
      );
      return { status: rows[0]?.refusal ?? ("archived" as const) };
    }
    return {
      status: "created" as const,
      import: await selectBaseImportState(client, id),
    };
  });
}

/** The time of the creation in microseconds and the id of the last import of a page. */
export type BaseImportCursor = { key: string; id: string };
export type ListBaseImportsResult =
  | { status: "ok"; items: BaseImport[]; next: BaseImportCursor | null }
  | BaseRefusal;

/** The imports of the actor into the base, the last one first. */
export function listBaseImports(
  actor: Actor,
  baseId: string,
  input: { limit: number; after: BaseImportCursor | null },
): Promise<ListBaseImportsResult> {
  return withActingAccount(actor, async (client) => {
    const refusal = await baseRefusal(client, baseId);
    if (refusal) return refusal;
    const key = "(extract(epoch FROM i.created_at) * 1000000)::bigint";
    // One extra row tells whether another page follows.
    const { rows } = await client.query<{ key: string; json: BaseImport }>(
      `SELECT ${key}::text AS key,
              (SELECT row_to_json(f) FROM (SELECT ${columns(FIELD_SQL)}) f) AS json
         FROM base_import i
        WHERE i.base_id = $1
          AND ($2::bigint IS NULL OR (${key}, i.id) < ($2::bigint, $3::uuid))
        ORDER BY i.created_at DESC, i.id DESC
        LIMIT $4`,
      [
        baseId,
        input.after?.key ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      status: "ok" as const,
      items: page.map(({ json }) => json),
      next:
        last && rows.length > input.limit
          ? { key: last.key, id: last.json.id }
          : null,
    };
  });
}

/** Null for an import that is unknown, of somebody else or in a base the actor may not edit. */
export async function getBaseImport(
  actor: Actor,
  importId: string,
): Promise<BaseImport | null> {
  if (!UUID.test(importId)) return null;
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<BaseImport>(
      `SELECT ${columns(FIELD_SQL)} FROM base_import i WHERE i.id = $1`,
      [importId],
    );
    return rows[0] ?? null;
  });
}

export type DiscardBaseImportResult =
  { status: "discarded" } | { status: "not_found" } | VersionConflict;

/** Deletes an import with everything uploaded. Ends its execution, what that created stays. */
export async function discardBaseImport(
  actor: Actor,
  importId: string,
  version: number,
): Promise<DiscardBaseImportResult> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const refused = await lockBaseImport(client, importId, version);
    if (refused) return refused;
    // A trigger puts the contents on the list of what the worker removes from the storage.
    await client.query("DELETE FROM base_import WHERE id = $1", [importId]);
    return { status: "discarded" as const };
  });
}

/** The rows of a CSV file that were left out, in the order of the file. Empty for other imports. */
export const listSkippedBaseRows = (
  actor: Actor,
  importId: string,
  input: { limit: number; after: number | null },
): Promise<ListSkippedRowsResult> =>
  listSkippedRows(actor, importId, input, "base_import");

/**
 * Deletes imports that were not executed in time and those of deleted accounts, with everything
 * uploaded. For the worker: it acts for no account, and to such a transaction the policies show
 * nothing but these.
 */
export async function deleteExpiredBaseImports(): Promise<void> {
  await query(
    `DELETE FROM base_import
      WHERE expires_at <= now()
         OR created_by IN (SELECT id FROM auth_user WHERE deleted_at IS NOT NULL)`,
  );
}
