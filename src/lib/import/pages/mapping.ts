import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { selectLegacyTypes } from "@/lib/pages/page-types";
import { UUID, isPageOf } from "@/lib/pages/read";
import { resolveMapping, type MappingDecision, type Target } from "../mapping";
import {
  lockPageImport,
  selectPageImportState,
  type PageImportState,
} from "./index";
import { SOURCE_LABELS_SQL } from "./items";
import { selectClosed } from "./preview";

/**
 * Where an import goes and what the labels that it names are in Qatlas One, read and set by the actor it belongs to.
 * Setting it ends a preview, complete or being made. Once the execution has begun it stays as it is.
 */

export type LabelDecision = { source: string; target: string | null };
export type LabelEntry = {
  source: string;
  /** Id of the label, null: left out. */
  label: string | null;
  /** Deprecated, see label: the same as an entry of the catalog page-types. */
  target: string | null;
  /** False when the label only comes from the same name. */
  decided: boolean;
  /** Pages that name it. */
  pages: number;
};

const NO_TARGETS = {
  status: [],
  type: [],
  label: [],
  person: [],
  field: [],
};

/** Every name once, in the order of the names. */
export const resolveLabels = (
  names: readonly string[],
  decisions: readonly MappingDecision[],
  active: Target[],
) =>
  resolveMapping(
    // Stored as decisions about types, as they were before pages had labels.
    names.map((type) => ({ type })),
    decisions,
    { ...NO_TARGETS, type: active },
  );

export type StoredPageMapping = {
  workspaceId: string;
  placeId: string;
  version: number;
  isRead: boolean;
  parentId: string | null;
  /** Deprecated, as it was sent: a label, or a page type from before pages had labels. */
  defaultType: string | null;
  keepOriginals: boolean;
  /** With labels as targets. */
  decisions: MappingDecision[];
  /** The active labels of the workspace in their order. */
  active: Target[];
  /** What the source names, with the number of pages. */
  labels: { source: string; pages: number }[];
  /** The label of an id that may also be one of a page type, see page-types.ts. */
  labelOf: (id: string | null) => string | null;
  /** The other way round, for the deprecated fields. */
  typeOf: (label: string | null) => string | null;
};

/** Null when the actor does not see the import. */
export async function selectPageMapping(
  client: PoolClient,
  importId: string,
): Promise<StoredPageMapping | null> {
  const { rows } = await client.query<
    Omit<StoredPageMapping, "labelOf" | "typeOf">
  >(
    `SELECT i.workspace_id AS "workspaceId", i.place_id AS "placeId", i.version,
            i.page_count IS NOT NULL AS "isRead", i.parent_id AS "parentId",
            i.default_type_id AS "defaultType", i.keep_originals AS "keepOriginals",
            i.type_mapping AS decisions,
            (SELECT COALESCE(json_agg(json_build_object('id', l.id, 'name', l.name)
                                      ORDER BY l.position, l.id), '[]'::json)
               FROM label l WHERE l.workspace_id = i.workspace_id AND l.active) AS active,
            (SELECT COALESCE(json_agg(x), '[]'::json)
               FROM (SELECT n.source, count(*) AS pages
                       FROM page_import_item t
                      CROSS JOIN LATERAL jsonb_array_elements_text(${SOURCE_LABELS_SQL}) n (source)
                      WHERE t.import_id = i.id
                      GROUP BY n.source) x) AS labels
       FROM page_import i WHERE i.id = $1`,
    [importId],
  );
  const found = rows[0];
  if (!found) return null;
  const types = await selectLegacyTypes(client, found.workspaceId);
  const byType = new Map(types.map(({ id, label }) => [id, label]));
  const labelOf = (id: string | null) =>
    id !== null && byType.has(id) ? byType.get(id)! : id;
  return {
    ...found,
    decisions: found.decisions.map((decision) => ({
      ...decision,
      target: labelOf(decision.target),
    })),
    labelOf,
    typeOf: (label) =>
      (label !== null && types.find((type) => type.label === label)?.id) ||
      label,
  };
}

export type PageLabelsPage =
  | {
      status: "ok";
      items: LabelEntry[];
      /** Number of entries up to here, null on the last page. */
      next: number | null;
      /** Of the import. */
      version: number;
    }
  /** Its labels are not known before it was read. */
  | { status: "not_found" | "not_read" };

/** The labels that the source names, with what they are in Qatlas One. */
export async function listImportLabels(
  actor: Actor,
  importId: string,
  input: { limit: number; after: number | null },
): Promise<PageLabelsPage> {
  if (!UUID.test(importId)) return { status: "not_found" };
  const stored = await withActingAccount(actor, (client) =>
    selectPageMapping(client, importId),
  );
  if (!stored) return { status: "not_found" };
  if (!stored.isRead) return { status: "not_read" };
  const { labels, decisions, active, version, typeOf } = stored;
  const pages = new Map(labels.map((label) => [label.source, label.pages]));
  const entries = resolveLabels([...pages.keys()], decisions, active);
  const start = input.after ?? 0;
  const end = start + input.limit;
  return {
    status: "ok",
    items: entries.slice(start, end).map(({ source, target, decided }) => ({
      source,
      label: target,
      target: typeOf(target),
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
    labels?: LabelDecision[];
    /** Deprecated, see labels. */
    types?: LabelDecision[];
    /** Deprecated: the label of pages that would get none. null: none. */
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
    const { labelOf } = stored;
    // A page type without a label stands for no label.
    const isAllowed = (label: string | null) =>
      label === null || stored.active.some(({ id }) => id === label);

    const known = new Set(stored.labels.map(({ source }) => source));
    const decisions = new Map(stored.decisions.map((d) => [d.source, d]));
    const changed = new Set<string>();
    for (const list of ["labels", "types"] as const) {
      for (const [index, { source, target }] of (input[list] ?? []).entries()) {
        const at = `${list}.${index}`;
        if (!known.has(source)) {
          return invalid(`${at}.source`, "The import names no such label.");
        }
        if (changed.has(source)) {
          return invalid(`${at}.source`, "It is there twice.");
        }
        changed.add(source);
        const label = labelOf(target?.toLowerCase() ?? null);
        if (!isAllowed(label)) return invalid(`${at}.target`, LABEL);
        decisions.set(source, {
          kind: "type",
          field: null,
          source,
          target: label,
        });
      }
    }
    const defaultType =
      input.defaultType === undefined
        ? stored.defaultType
        : (input.defaultType?.toLowerCase() ?? null);
    if (input.defaultType && !isAllowed(labelOf(defaultType))) {
      return invalid("defaultType", LABEL);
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

const LABEL = "Not an active label of the workspace.";
