import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { legacyLabelsSql } from "@/lib/pages/page-types";
import { UUID } from "@/lib/pages/read";

/** The lists of the pages and files of an import, in the order of their numbers. */

/** The names of labels that the source gives an entry; an import from before has a type at most. */
export const SOURCE_LABELS_SQL = `COALESCE(t.source_labels,
  CASE WHEN t.source_type IS NOT NULL THEN jsonb_build_array(t.source_type) END)`;
/** The labels of the preview by id, JSON null when the source says nothing about them. */
export const RESULT_LABELS_SQL = `COALESCE(t.result->'labels',
  to_jsonb(${legacyLabelsSql("(t.result->>'type')::uuid")}))`;

/** What the source says about an entry, in SQL. */
export const SOURCE_SQL = {
  number: "t.number",
  kind: "t.kind",
  path: "t.path",
  parent: "t.parent_number",
  title: "t.title",
  sourceLabels: `COALESCE(${SOURCE_LABELS_SQL}, '[]'::jsonb)`,
  labels: `CASE WHEN t.kind = 'page' THEN ${RESULT_LABELS_SQL} END`,
  customFields: "t.result->'customFields'",
  droppedFields: "COALESCE(t.result->'droppedFields', '[]'::jsonb)",
  sourceType: "t.source_type",
  type: "t.result->'type'",
  error: "t.error",
  notes: "COALESCE(t.notes->'items', '[]'::jsonb)",
  noteCount:
    "COALESCE(jsonb_array_length(t.notes->'items') + (t.notes->>'omitted')::integer, 0)",
};
export type PageItemQuery = {
  limit: number;
  /** Number of the last entry of the page before. */
  after: number | null;
};
export type PageItemPage<T> =
  | {
      status: "ok";
      items: T[];
      /** Number of the last entry of the page, null on the last page. */
      next: number | null;
      /** Of the import. */
      version: number;
    }
  | { status: "not_found" | "not_shown" };

/**
 * A page of the entries t of an import i. fields are SQL expressions by name, shown is the SQL
 * condition for the import to have them, and a filter with a value compares its expression with it.
 */
export async function listPageItems<T>(
  actor: Actor,
  importId: string,
  { limit, after }: PageItemQuery,
  from: {
    fields: Record<string, string>;
    shown: string;
    filters: { by: string; value: string | undefined }[];
  },
): Promise<PageItemPage<T>> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const fields = Object.entries(from.fields)
      .map(([name, value]) => `${value} AS "${name}"`)
      .join(", ");
    const values: unknown[] = [importId, after ?? 0, limit + 1];
    const filters = from.filters.flatMap(({ by, value }) =>
      value === undefined ? [] : `AND ${by} = $${values.push(value)}`,
    );
    // One statement, so that the entries belong to the state whose version is told. One extra row
    // tells whether another page follows.
    const { rows } = await client.query<{
      isShown: boolean;
      version: number;
      numbers: number[] | null;
      items: T[] | null;
    }>(
      `SELECT ${from.shown} AS "isShown", i.version, p.numbers, p.items
         FROM page_import i CROSS JOIN LATERAL (
           SELECT array_agg(x.number ORDER BY x.number) AS numbers,
                  json_agg(x.json ORDER BY x.number) AS items
             FROM (SELECT t.number, (SELECT row_to_json(f) FROM (SELECT ${fields}) f) AS json
                     FROM page_import_item t
                    WHERE t.import_id = i.id AND ${from.shown}
                      AND (t.kind <> 'original' OR i.keep_originals)
                      AND t.number > $2 ${filters.join(" ")}
                    ORDER BY t.number LIMIT $3) x) p
        WHERE i.id = $1`,
      values,
    );
    const found = rows[0];
    if (!found) return { status: "not_found" as const };
    if (!found.isShown) return { status: "not_shown" as const };
    const items = (found.items ?? []).slice(0, limit);
    const isLast = (found.items?.length ?? 0) <= limit;
    return {
      status: "ok" as const,
      items,
      next: isLast ? null : found.numbers![items.length - 1]!,
      version: found.version,
    };
  });
}
