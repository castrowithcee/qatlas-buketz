import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { clientHasProjectPermission } from "@/lib/permissions";
import type { CsvImport } from "./columns";
import type { Reconciliation } from "./count";
import type { TaskImportFile } from "./format";
import { EXECUTION_SHOWN_SQL } from "./job";
import {
  EXECUTION_RESULTS,
  type ExecutionResult,
  type ImportStatus,
  type PreviewOutcome,
} from "./rules";

export * from "./assign";
export * from "./buketz-csv";
export * from "./columns";
export * from "./csv";
export type { Reconciled, Reconciliation } from "./count";
export * from "./execute";
export * from "./format";
export type {
  InvalidMapping,
  MappingDecision,
  MappingEntry,
  Targets,
} from "./mapping";
export * from "./preview";
export * from "./reconciliation";
export * from "./rules";
export * from "./skipped";

/**
 * Imports of tasks into a project. An import belongs to the actor that uploaded it, the account in
 * person or one of its tokens, and is only reached with project.edit in its project. To everybody
 * else it does not exist, and because nobody else sees an import, it is not recorded as a change of
 * the workspace either. Only its execution writes tasks.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Where an import stands, without anything of what was uploaded. */
export type ImportState = {
  id: string;
  projectId: string;
  status: ImportStatus;
  /** Why it failed, null otherwise. */
  errorCode: string | null;
  taskCount: number;
  commentCount: number;
  version: number;
  createdAt: string;
  /** When it is deleted unless it is executed before. */
  expiresAt: string | null;
};
/** Totals of a preview: tasks by outcome, comments, values that cannot be mapped, and errors. */
export type ImportSummary = Record<
  PreviewOutcome | "newComments" | "importedComments" | "unmapped" | "errors",
  number
>;
/** How far the execution is: tasks by what became of them, and what it left out. */
export type ImportExecution = Record<
  ExecutionResult | "remaining" | "newComments" | "problems",
  number
>;
export type TaskImport = ImportState & {
  source: string;
  /** Null while there is no complete preview for the current mapping. */
  summary: ImportSummary | null;
  /** Null until the preview is executed. */
  execution: ImportExecution | null;
  /** Null until the execution is over. */
  reconciliation: Reconciliation | null;
  /** Null unless a CSV file was uploaded. */
  csv:
    | (Pick<CsvImport, "unmappedColumns" | "missingOriginId"> & {
        skippedRows: number;
      })
    | null;
};
export type ImportField = keyof TaskImport;

const instant = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const STATE_SQL: Record<keyof ImportState, string> = {
  id: "i.id",
  projectId: "i.project_id",
  status: "i.status",
  errorCode: "i.error_code",
  taskCount: "i.task_count",
  commentCount: "i.comment_count",
  version: "i.version",
  createdAt: instant("i.created_at"),
  expiresAt: instant("i.expires_at"),
};
const FIELD_SQL: Record<ImportField, string> = {
  ...STATE_SQL,
  source: "i.source",
  summary: "i.summary",
  execution: `CASE WHEN ${EXECUTION_SHOWN_SQL} THEN (
    SELECT json_build_object(
             'remaining', count(*) FILTER (WHERE t.step <> 'done'),
             ${EXECUTION_RESULTS.map((result) => `'${result}', count(*) FILTER (WHERE t.executed = '${result}')`).join(", ")},
             'newComments', COALESCE(sum(t.comments_added), 0),
             'problems', COALESCE(sum(jsonb_array_length(t.problems)), 0))
      FROM task_import_item t WHERE t.import_id = i.id) END`,
  reconciliation: "CASE WHEN i.status = 'executed' THEN i.reconciliation END",
  csv: `CASE WHEN i.csv IS NOT NULL THEN json_build_object(
    'unmappedColumns', i.csv->'unmappedColumns',
    'missingOriginId', i.csv->'missingOriginId',
    'skippedRows', jsonb_array_length(i.csv->'skipped')) END`,
};
const columns = (sql: Record<string, string>) =>
  Object.entries(sql)
    .map(([field, value]) => `${value} AS "${field}"`)
    .join(", ");

/** For operations with a transaction of their own. The import has to be visible. */
export async function selectImportState(
  client: PoolClient,
  importId: string,
): Promise<ImportState> {
  const { rows } = await client.query<ImportState>(
    `SELECT ${columns(STATE_SQL)} FROM task_import i WHERE i.id = $1`,
    [importId],
  );
  return rows[0]!;
}

/** Locks the import for a change based on the version, or tells why it cannot be changed. */
export async function lockImport(
  client: PoolClient,
  importId: string,
  version: number,
): Promise<{ status: "not_found" } | VersionConflict | null> {
  // The policy shows only what the actor may change.
  const { rows } = await client.query(
    "SELECT 1 FROM task_import WHERE id = $1",
    [importId],
  );
  return rows[0]
    ? lockVersion(client, "task_import", importId, version)
    : { status: "not_found" };
}

type ProjectRefusal = { status: "not_found" | "forbidden" };

/** Why the actor may not import into the project, null when it may. */
async function projectRefusal(
  client: PoolClient,
  projectId: string,
): Promise<ProjectRefusal | null> {
  if (await clientHasProjectPermission(client, projectId, "project.edit")) {
    return null;
  }
  return (await clientHasProjectPermission(client, projectId, "project.view"))
    ? { status: "forbidden" }
    : { status: "not_found" };
}

/** Null when the actor may import into the project. */
export function refusedImport(
  actor: Actor,
  projectId: string,
): Promise<ProjectRefusal | null> {
  return withActingAccount(actor, (client) =>
    projectRefusal(client, projectId),
  );
}

export type CreateImportResult =
  { status: "created"; import: ImportState } | ProjectRefusal;

/** Keeps what was uploaded for the mapping and the preview. Needs project.edit in the project. */
export function createImport(
  actor: Actor,
  projectId: string,
  file: TaskImportFile,
  csv?: CsvImport,
): Promise<CreateImportResult> {
  return withActingAccount(actor, async (client) => {
    const refusal = await projectRefusal(client, projectId);
    if (refusal) return refusal;
    const id = randomUUID();
    await client.query(
      `INSERT INTO task_import
         (id, workspace_id, project_id, created_by, created_by_token, source, format_version,
          task_count, comment_count, csv)
       SELECT $1, workspace_id, id, $3, $4, $5, $6, $7, $8, $9 FROM project WHERE id = $2`,
      [
        id,
        projectId,
        actor.accountId,
        actor.tokenId ?? null,
        file.source,
        file.formatVersion,
        file.tasks.length,
        file.tasks.reduce((sum, task) => sum + (task.comments?.length ?? 0), 0),
        csv ? JSON.stringify(csv) : null,
      ],
    );
    await client.query(
      `INSERT INTO task_import_item (import_id, workspace_id, number, data)
       SELECT i.id, i.workspace_id, t.number, t.data
         FROM task_import i,
              jsonb_array_elements($2::jsonb) WITH ORDINALITY AS t (data, number)
        WHERE i.id = $1`,
      [id, JSON.stringify(file.tasks)],
    );
    return {
      status: "created" as const,
      import: await selectImportState(client, id),
    };
  });
}

/** The time of the upload in microseconds and the id of the last import of a page. */
export type ImportCursor = { key: string; id: string };
export type ListImportsResult =
  | { status: "ok"; items: TaskImport[]; next: ImportCursor | null }
  | ProjectRefusal;

/** The imports of the actor into the project, the last one first. */
export function listImportsPage(
  actor: Actor,
  projectId: string,
  input: { limit: number; after: ImportCursor | null },
): Promise<ListImportsResult> {
  return withActingAccount(actor, async (client) => {
    const refusal = await projectRefusal(client, projectId);
    if (refusal) return refusal;
    const key = "(extract(epoch FROM i.created_at) * 1000000)::bigint";
    // One extra row tells whether another page follows.
    const { rows } = await client.query<{ key: string; json: TaskImport }>(
      `SELECT ${key}::text AS key,
              (SELECT row_to_json(f) FROM (SELECT ${columns(FIELD_SQL)}) f) AS json
         FROM task_import i
        WHERE i.project_id = $1
          AND ($2::bigint IS NULL OR (${key}, i.id) < ($2::bigint, $3::uuid))
        ORDER BY i.created_at DESC, i.id DESC
        LIMIT $4`,
      [
        projectId,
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

/** Null for an import that is unknown, of somebody else or in a project the actor may not edit. */
export async function getImport(
  actor: Actor,
  importId: string,
): Promise<TaskImport | null> {
  if (!UUID.test(importId)) return null;
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<TaskImport>(
      `SELECT ${columns(FIELD_SQL)} FROM task_import i WHERE i.id = $1`,
      [importId],
    );
    return rows[0] ?? null;
  });
}

export type DiscardImportResult =
  { status: "discarded" } | { status: "not_found" } | VersionConflict;

/** Deletes an import with everything uploaded. Ends its execution, what that created stays. */
export async function discardImport(
  actor: Actor,
  importId: string,
  version: number,
): Promise<DiscardImportResult> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const refused = await lockImport(client, importId, version);
    if (refused) return refused;
    await client.query("DELETE FROM task_import WHERE id = $1", [importId]);
    return { status: "discarded" as const };
  });
}

/**
 * Deletes imports that were not executed in time and those of deleted accounts, with everything
 * uploaded. For the worker: it acts for no account, and to such a transaction the policies show
 * nothing but these.
 */
export async function deleteExpiredImports(): Promise<void> {
  await query(
    `DELETE FROM task_import
      WHERE expires_at <= now()
         OR created_by IN (SELECT id FROM auth_user WHERE deleted_at IS NOT NULL)`,
  );
}
