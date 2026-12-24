import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { UUID, type PagePlace } from "@/lib/pages/read";
import { clientHasPlacePermission } from "@/lib/permissions";
import {
  PAGE_EXECUTION_RESULTS,
  type PageExecutionResult,
  type PageImportError,
  type PageImportFormat,
  type PageImportStatus,
} from "./rules";
import { EXECUTION_SHOWN_SQL } from "../job";
import type { PageImportSummary } from "./preview";
import type { PageReconciliation } from "./reconciliation";

export { PAGE_IMPORT_JOB } from "./job";
export * from "./mapping";
export * from "./preview";
export {
  listPageExecution,
  requestPageExecution,
  type PageExecutionField,
  type PageExecutionFinding,
  type PageExecutionItem,
  type RequestPageExecutionResult,
} from "./execute";
export type { PageOverwrite } from "./overwrite";
export * from "./reconciliation";
export * from "./rights";
export * from "./rules";
export * from "./run";
export * from "./upload";

/**
 * Imports of a collection of Markdown files as pages into a project or teamspace. An import belongs
 * to the actor that made it, the account in person or one of its tokens, and is only reached with
 * project.edit in its place. To everybody else it does not exist, and because nobody else sees an
 * import, it is not recorded as a change of the workspace either.
 *
 * Its source, paths, titles and contents are foreign: no log, no error of a job and no answer to a
 * write names them.
 */

/** Where an import stands, without anything of what was uploaded. */
export type PageImportState = {
  id: string;
  /** Of the two only the one of the kind of place is set. */
  projectId: string | null;
  teamspaceId: string | null;
  status: PageImportStatus;
  /** Why it failed, null otherwise. */
  errorCode: PageImportError | null;
  /** Null until it was read. */
  pageCount: number | null;
  fileCount: number | null;
  version: number;
  createdAt: string;
  /** When it is deleted unless it is executed before. */
  expiresAt: string | null;
};
export type PageImport = PageImportState & {
  source: string;
  /** Known once it was read. */
  format: PageImportFormat;
  uploaded: { files: number; bytes: number; archive: boolean };
  parentId: string | null;
  defaultType: string | null;
  keepOriginals: boolean;
  /** Null until it was read. */
  skipped: SkippedEntries | null;
  /** Null while there is no complete preview for the current mapping. */
  summary: PageImportSummary | null;
  /** Null until the preview is executed. */
  execution: PageExecutionProgress | null;
  /** Null until the execution is over. */
  reconciliation: PageReconciliation | null;
};
/** Pages and files by what became of them. */
export type PageExecutionProgress = Record<PageExecutionResult, number> & {
  /** Those that are not complete yet, and what there is in all. */
  remaining: number;
  total: number;
  problems: number;
};
export type PageImportField = keyof PageImport;

export type SkippedEntries = {
  macos: number;
  hidden: number;
  system: number;
  /** The first paths that came more than once. */
  duplicates: string[];
  duplicateCount: number;
};

const instant = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const placeOf = (kind: PagePlace["kind"]) =>
  `(SELECT p.id FROM place p WHERE p.id = i.place_id AND p.kind = '${kind}')`;
const STATE_SQL: Record<keyof PageImportState, string> = {
  id: "i.id",
  projectId: placeOf("project"),
  teamspaceId: placeOf("teamspace"),
  status: "i.status",
  errorCode: "i.error_code",
  pageCount: "i.page_count",
  fileCount: "i.file_count",
  version: "i.version",
  createdAt: instant("i.created_at"),
  expiresAt: instant("i.expires_at"),
};
const FIELD_SQL: Record<PageImportField, string> = {
  ...STATE_SQL,
  source: "i.source",
  format: "i.format",
  uploaded: `(SELECT json_build_object('files', count(*), 'bytes', COALESCE(sum(c.size), 0),
                                       'archive', COALESCE(bool_or(c.path IS NULL), false))
                FROM page_import_content c WHERE c.import_id = i.id)`,
  parentId: "i.parent_id",
  defaultType: "i.default_type_id",
  keepOriginals: "i.keep_originals",
  skipped: "i.skipped",
  summary: "i.summary",
  execution: `CASE WHEN ${EXECUTION_SHOWN_SQL} THEN (
    SELECT json_build_object(
             'total', count(*), 'remaining', count(*) FILTER (WHERE t.step <> 'done'),
             ${PAGE_EXECUTION_RESULTS.map((result) => `'${result}', count(*) FILTER (WHERE t.executed = '${result}')`).join(", ")},
             'problems', COALESCE(sum(jsonb_array_length(t.problems)), 0))
      FROM page_import_item t
     WHERE t.import_id = i.id AND (t.kind <> 'original' OR i.keep_originals)) END`,
  reconciliation: "i.reconciliation",
};
const columns = (sql: Record<string, string>) =>
  Object.entries(sql)
    .map(([field, value]) => `${value} AS "${field}"`)
    .join(", ");

/** For operations with a transaction of their own. The import has to be visible. */
export async function selectPageImportState(
  client: PoolClient,
  importId: string,
): Promise<PageImportState> {
  const { rows } = await client.query<PageImportState>(
    `SELECT ${columns(STATE_SQL)} FROM page_import i WHERE i.id = $1`,
    [importId],
  );
  return rows[0]!;
}

/** Locks the import for a change based on the version, or tells why it cannot be changed. */
export async function lockPageImport(
  client: PoolClient,
  importId: string,
  version: number,
): Promise<{ status: "not_found" } | VersionConflict | null> {
  // The policy shows only what the actor may change.
  const { rows } = await client.query(
    "SELECT 1 FROM page_import WHERE id = $1",
    [importId],
  );
  return rows[0]
    ? lockVersion(client, "page_import", importId, version)
    : { status: "not_found" };
}

type PlaceRefusal = { status: "not_found" | "forbidden" };

/** Why the actor may not import into the place, null when it may. */
async function placeRefusal(
  client: PoolClient,
  place: PagePlace,
): Promise<PlaceRefusal | null> {
  const may = (permission: "project.view" | "project.edit") =>
    clientHasPlacePermission(client, place.kind, place.id, permission);
  if (await may("project.edit")) return null;
  return { status: (await may("project.view")) ? "forbidden" : "not_found" };
}

export type CreatePageImportResult =
  | { status: "created"; import: PageImportState }
  | PlaceRefusal
  | { status: "archived" };

/**
 * An import that takes contents next. One from a source that was imported into the place before
 * starts with what was decided then.
 */
export function createPageImport(
  actor: Actor,
  place: PagePlace,
  source: string,
): Promise<CreatePageImportResult> {
  return withActingAccount(actor, async (client) => {
    const refusal = await placeRefusal(client, place);
    if (refusal) return refusal;
    const found = await client.query<{ open: boolean }>(
      "SELECT app.place_is_open($1) AS open",
      [place.id],
    );
    if (!found.rows[0]!.open) return { status: "archived" as const };
    const id = randomUUID();
    await client.query(
      `INSERT INTO page_import
         (id, workspace_id, place_id, created_by, created_by_token, source,
          parent_id, type_mapping, default_type_id, keep_originals)
       SELECT $1::uuid, p.workspace_id, p.id, $3::uuid, $4::uuid, $5::text,
              s.parent_id, COALESCE(s.type_mapping, '[]'::jsonb), s.default_type_id,
              COALESCE(s.keep_originals, false)
         FROM place p LEFT JOIN page_import_source s
           ON s.place_id = p.id AND s.source = $5::text AND ${HAS_ORIGINS_SQL}
        WHERE p.id = $2::uuid`,
      [id, place.id, actor.accountId, actor.tokenId ?? null, source],
    );
    return {
      status: "created" as const,
      import: await selectPageImportState(client, id),
    };
  });
}

/** SQL condition for a source s of which something is still there. */
export const HAS_ORIGINS_SQL = `EXISTS (
  SELECT 1 FROM page_import_origin o WHERE o.place_id = s.place_id AND o.source = s.source)`;

/** The time of the creation in microseconds and the id of the last import of a page. */
export type PageImportCursor = { key: string; id: string };
export type ListPageImportsResult =
  | { status: "ok"; items: PageImport[]; next: PageImportCursor | null }
  | PlaceRefusal;

/** The imports of the actor into the place, the last one first. */
export function listPageImports(
  actor: Actor,
  place: PagePlace,
  input: { limit: number; after: PageImportCursor | null },
): Promise<ListPageImportsResult> {
  return withActingAccount(actor, async (client) => {
    const refusal = await placeRefusal(client, place);
    if (refusal) return refusal;
    const key = "(extract(epoch FROM i.created_at) * 1000000)::bigint";
    // One extra row tells whether another page follows.
    const { rows } = await client.query<{ key: string; json: PageImport }>(
      `SELECT ${key}::text AS key,
              (SELECT row_to_json(f) FROM (SELECT ${columns(FIELD_SQL)}) f) AS json
         FROM page_import i
        WHERE i.place_id = $1
          AND ($2::bigint IS NULL OR (${key}, i.id) < ($2::bigint, $3::uuid))
        ORDER BY i.created_at DESC, i.id DESC
        LIMIT $4`,
      [
        place.id,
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

/** Null for an import that is unknown, of somebody else or in a place the actor may not edit. */
export async function getPageImport(
  actor: Actor,
  importId: string,
): Promise<PageImport | null> {
  if (!UUID.test(importId)) return null;
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<PageImport>(
      `SELECT ${columns(FIELD_SQL)} FROM page_import i WHERE i.id = $1`,
      [importId],
    );
    return rows[0] ?? null;
  });
}

export type DiscardPageImportResult =
  { status: "discarded" } | { status: "not_found" } | VersionConflict;

/** Deletes an import with everything uploaded. */
export async function discardPageImport(
  actor: Actor,
  importId: string,
  version: number,
): Promise<DiscardPageImportResult> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const refused = await lockPageImport(client, importId, version);
    if (refused) return refused;
    // Triggers put the contents on the list of what the worker removes from the storage.
    await client.query("DELETE FROM page_import WHERE id = $1", [importId]);
    return { status: "discarded" as const };
  });
}

/**
 * Deletes imports that were not executed in time and those of deleted accounts, with everything
 * uploaded. For the worker: it acts for no account, and to such a transaction the policies show
 * nothing but these.
 */
export async function deleteExpiredPageImports(): Promise<void> {
  await query(
    `DELETE FROM page_import
      WHERE expires_at <= now()
         OR created_by IN (SELECT id FROM auth_user WHERE deleted_at IS NOT NULL)`,
  );
}
