import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { pageTypesSql, typeSql } from "@/lib/pages/page-types";
import { UUID, isPageOf } from "@/lib/pages/read";
import { resolveMapping, type MappingDecision, type Target } from "../mapping";
import {
  lockPageImport,
  selectPageImportState,
  type PageImportState,
} from "./index";
import { selectClosed } from "./preview";

/**
 * Where an import goes and what its types are in Buketz, read and set by the actor it belongs to.
 * Setting it ends a preview, complete or being made. Once the execution has begun it stays as it is.
 */

export type TypeDecision = { source: string; target: string | null };
export type TypeEntry = TypeDecision & {
  /** False when the target only comes from the same name. */
  decided: boolean;
  /** Pages that name the type. */
  pages: number;
};

const NO_TARGETS = {
  status: [],
  type: [],
  label: [],
  person: [],
  field: [],
};

/** Every type once, in the order of its name. */
export const resolveTypes = (
  types: readonly string[],
  decisions: readonly MappingDecision[],
  active: Target[],
) =>
  resolveMapping(
    types.map((type) => ({ type })),
    decisions,
    { ...NO_TARGETS, type: active },
  );

export type StoredPageMapping = {
  workspaceId: string;
  placeId: string;
  version: number;
  isRead: boolean;
  parentId: string | null;
  defaultType: string | null;
  keepOriginals: boolean;
  decisions: MappingDecision[];
  /** The active page types of the workspace in their order. */
  active: Target[];
  /** That of a page without a label, null in a workspace without one like that. */
  plainType: string | null;
  /** What the source names, with the number of pages. */
  types: { source: string; pages: number }[];
};

/** Null when the actor does not see the import. */
export async function selectPageMapping(
  client: PoolClient,
  importId: string,
): Promise<StoredPageMapping | null> {
  const { rows } = await client.query<StoredPageMapping>(
    `SELECT i.workspace_id AS "workspaceId", i.place_id AS "placeId", i.version,
            i.page_count IS NOT NULL AS "isRead", i.parent_id AS "parentId",
            i.default_type_id AS "defaultType", i.keep_originals AS "keepOriginals",
            i.type_mapping AS decisions,
            (SELECT COALESCE(json_agg(json_build_object('id', t.id, 'name', t.name)
                                      ORDER BY t.position, t.id), '[]'::json)
               FROM ${pageTypesSql("i.workspace_id")} t WHERE t.active) AS active,
            ${typeSql("i.workspace_id", "'{}'::uuid[]")} AS "plainType",
            (SELECT COALESCE(json_agg(x), '[]'::json)
               FROM (SELECT source_type AS source, count(*) AS pages FROM page_import_item
                      WHERE import_id = i.id AND source_type IS NOT NULL
                      GROUP BY source_type) x) AS types
       FROM page_import i WHERE i.id = $1`,
    [importId],
  );
  return rows[0] ?? null;
}

export type PageTypesPage =
  | {
      status: "ok";
      items: TypeEntry[];
      /** Number of entries up to here, null on the last page. */
      next: number | null;
      /** Of the import. */
      version: number;
    }
  /** Its types are not known before it was read. */
  | { status: "not_found" | "not_read" };

/** The types that the source names, with what they are in Buketz. */
export async function listPageTypes(
  actor: Actor,
  importId: string,
  input: { limit: number; after: number | null },
): Promise<PageTypesPage> {
  if (!UUID.test(importId)) return { status: "not_found" };
  const stored = await withActingAccount(actor, (client) =>
    selectPageMapping(client, importId),
  );
  if (!stored) return { status: "not_found" };
  if (!stored.isRead) return { status: "not_read" };
  const { types, decisions, active, version } = stored;
  const pages = new Map(types.map((type) => [type.source, type.pages]));
  const entries = resolveTypes([...pages.keys()], decisions, active);
  const start = input.after ?? 0;
  const end = start + input.limit;
  return {
    status: "ok",
    items: entries.slice(start, end).map(({ source, target, decided }) => ({
      source,
      target,
      decided,
      pages: pages.get(source)!,
    })),
    next: end < entries.length ? end : null,
    version,
  };
}

export type ChangePageMappingResult =
  | { status: "changed"; import: PageImportState }
  | { status: "not_found" | "not_read" | "executing" | "executed" }
  | { status: "invalid"; field: string; message: string }
  | VersionConflict;

/**
 * Changes what is given, everything else stays. Messages must not repeat what the source holds,
 * because refusals are stored.
 */
export async function changePageMapping(
  actor: Actor,
  importId: string,
  input: {
    version: number;
    types?: TypeDecision[];
    /** null: that of a page without a label. */
    defaultType?: string | null;
    /** null: the top of the place. */
    parentId?: string | null;
    keepOriginals?: boolean;
  },
): Promise<ChangePageMappingResult> {
  if (!UUID.test(importId)) return { status: "not_found" };
  const invalid = (field: string, message: string) => ({
    status: "invalid" as const,
    field,
    message,
  });
  return withActingAccount(actor, async (client) => {
    const refused = await lockPageImport(client, importId, input.version);
    if (refused) return refused;
    const closed = await selectClosed(client, importId);
    if (closed) return { status: closed };
    const stored = (await selectPageMapping(client, importId))!;
    const isActive = (type: string) =>
      stored.active.some(({ id }) => id === type);

    const known = new Set(stored.types.map(({ source }) => source));
    const decisions = new Map(stored.decisions.map((d) => [d.source, d]));
    const changed = new Set<string>();
    for (const [index, { source, target }] of (input.types ?? []).entries()) {
      const at = `types.${index}`;
      if (!known.has(source)) {
        return invalid(`${at}.source`, "The import names no such type.");
      }
      if (changed.has(source)) {
        return invalid(`${at}.source`, "It is there twice.");
      }
      changed.add(source);
      const type = target?.toLowerCase() ?? null;
      if (type !== null && !isActive(type))
        return invalid(`${at}.target`, TYPE);
      decisions.set(source, {
        kind: "type",
        field: null,
        source,
        target: type,
      });
    }
    const defaultType =
      input.defaultType === undefined
        ? stored.defaultType
        : (input.defaultType?.toLowerCase() ?? null);
    if (input.defaultType && !isActive(defaultType!)) {
      return invalid("defaultType", TYPE);
    }
    // The same whether the page is unknown, elsewhere or hidden from the actor.
    if (
      input.parentId &&
      !(await isPageOf(client, stored.placeId, input.parentId))
    ) {
      return invalid("parentId", "Not a page of this place.");
    }
    await client.query(
      `UPDATE page_import
          SET type_mapping = $2, default_type_id = $3, parent_id = $4, keep_originals = $5,
              status = 'read', summary = NULL, error_code = NULL
        WHERE id = $1`,
      [
        importId,
        JSON.stringify([...decisions.values()]),
        defaultType,
        input.parentId === undefined ? stored.parentId : input.parentId,
        input.keepOriginals ?? stored.keepOriginals,
      ],
    );
    return {
      status: "changed" as const,
      import: await selectPageImportState(client, importId),
    };
  });
}

const TYPE = "Not an active page type of the workspace.";
