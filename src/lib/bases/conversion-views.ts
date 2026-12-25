import type { PoolClient } from "pg";
import type { BaseFieldType } from "@/lib/fields/value";
import { loadOptionIds, loadShape, type EntryField } from "./entry";
import { filterConditions } from "./entry-filter";
import type { PlannedField, retypeField } from "./formula-plan";
import type { BaseViewPresentation } from "./rules";
import {
  resolveBaseViewOptions,
  type BaseViewOptions,
  type IgnoredBasePart,
} from "./view-options";

/** Which saved views leave out something as soon as a field has another type. */

export type AffectedView = {
  id: string;
  name: string;
  /** Of another base where that reads the field. */
  baseId: string;
  tableId: string;
  shared: boolean;
  /** What the view leaves out then, of its filter, sort, group and summaries. */
  parts: (Omit<IgnoredBasePart, "key"> & {
    key: Exclude<IgnoredBasePart["key"], "fields" | "widths">;
  })[];
};

type Retyped = Pick<ReturnType<typeof retypeField>, "writes" | "unavailable">;

/** The fields of a table as they are afterwards. What is not available is missing. */
export function fieldsAfter(
  fields: EntryField[],
  { id: fieldId, type }: { id: string; type: BaseFieldType },
  { writes, unavailable }: Retyped,
): EntryField[] {
  const gone = new Set(unavailable);
  const results = new Map(writes.map((write) => [write.id, write]));
  return fields
    .filter(({ id }) => !gone.has(id))
    .map((field) => {
      if (field.id === fieldId) return { ...field, type };
      const write = results.get(field.id);
      if (write) return { ...field, result: write.result, kept: write.stored };
      const { lookup } = field;
      if (!lookup?.fieldId) return field;
      if (lookup.fieldId === fieldId) {
        return { ...field, lookup: { ...lookup, type } };
      }
      const read = results.get(lookup.fieldId);
      return read
        ? { ...field, lookup: { ...lookup, result: read.result } }
        : field;
    });
}

/** What the options no longer find that they found before. Columns stay, whatever is in them. */
export function newlyIgnored(
  options: BaseViewOptions,
  before: Parameters<typeof resolveBaseViewOptions>[1],
  after: Parameters<typeof resolveBaseViewOptions>[1],
  presentation?: BaseViewPresentation,
): AffectedView["parts"] {
  const known = new Set(
    resolveBaseViewOptions(options, before, presentation).ignored.map((part) =>
      JSON.stringify(part),
    ),
  );
  return resolveBaseViewOptions(options, after, presentation).ignored.filter(
    (part): part is AffectedView["parts"][number] =>
      part.key !== "fields" &&
      part.key !== "widths" &&
      !known.has(JSON.stringify(part)),
  );
}

/** Of all tables that the actor sees. The personal views of others are only counted. */
export async function findAffectedViews(
  client: PoolClient,
  field: { id: string; tableId: string },
  type: BaseFieldType,
  plan: { fields: PlannedField[]; formulas: Retyped },
): Promise<{ items: AffectedView[]; hidden: number }> {
  const changed = new Set([
    field.id,
    ...plan.formulas.unavailable,
    ...plan.formulas.writes.map(({ id }) => id),
  ]);
  const naming = [
    ...changed,
    ...plan.fields.flatMap(({ id, lookup }) =>
      lookup?.target && changed.has(lookup.target.fieldId) ? id : [],
    ),
  ];
  const { rows: found } = await client.query<{
    id: string;
    tableId: string;
    options: BaseViewOptions;
    presentation: BaseViewPresentation;
  }>(
    `SELECT id, table_id AS "tableId", options, presentation FROM app.base_views_naming($1, $2::uuid[])`,
    [field.tableId, naming],
  );
  const parts = new Map<string, AffectedView["parts"]>();
  for (const [tableId, views] of Map.groupBy(found, (view) => view.tableId)) {
    const { fields } = await loadShape(client, tableId);
    const later = fieldsAfter(fields, { id: field.id, type }, plan.formulas);
    const named = views.flatMap(({ options }) =>
      filterConditions(options.filter).map(({ fieldId }) => fieldId),
    );
    const source = async (of: EntryField[]) => ({
      fields: of,
      optionIds: await loadOptionIds(client, of, named),
      gone: new Set<string>(),
    });
    const before = await source(fields);
    const after = await source(later);
    for (const { id, options, presentation } of views) {
      const lacking = newlyIgnored(options, before, after, presentation);
      if (lacking.length > 0) parts.set(id, lacking);
    }
  }
  const { rows: seen } = await client.query<Omit<AffectedView, "parts">>(
    `SELECT id, name, base_id AS "baseId", table_id AS "tableId", shared FROM base_view
      WHERE id = ANY ($1::uuid[]) ORDER BY position, id`,
    [[...parts.keys()]],
  );
  return {
    items: seen.map((view) => ({ ...view, parts: parts.get(view.id)! })),
    hidden: parts.size - seen.length,
  };
}
