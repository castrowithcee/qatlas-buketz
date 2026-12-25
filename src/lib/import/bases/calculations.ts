import { isDeepStrictEqual } from "node:util";
import type { NumberFormat } from "@/lib/bases";
import { resettleFormulas, type PlannedField } from "@/lib/bases/formula-plan";
import {
  copyFormula,
  FormulaSchema,
  loadFormula,
  showFormula,
  type Formula,
} from "@/lib/formulas";
import { linksInside } from "./format";
import type { FieldPlan, TablePlan } from "./mapping";
import { MAX_BASE_FORMULAS } from "./rules";

/**
 * The formulas and lookups of a source among the fields that come with it. A formula names fields by the ids of
 * the source, which are looked up among its own fields alone: one that leads anywhere else is no formula here.
 * What is judged here is judged once more when the field is added. Without database access.
 */

export type Calculations = {
  /** Where a formula or lookup stands in an order in which each one comes after what it reads. */
  place: (field: FieldPlan) => number;
  /** Of a formula that comes, with other formulas and lookups taken for what they result in. */
  formula: (field: FieldPlan) => Formula | null;
  /** The format chosen for its results, null for the one it is calculated with. */
  format: (field: FieldPlan) => NumberFormat | null;
  /** The formula with other fields. Null when one of them has none, or it cannot be read. */
  translate: (
    field: FieldPlan,
    targetOf: (field: FieldPlan) => string | null,
  ) => string | null;
  /** The formula as people read it, with the names in the source. */
  show: (field: FieldPlan) => string;
  /** The fields that a formula names, those on the way included, or that a lookup reads. */
  reads: (field: FieldPlan) => FieldPlan[];
};

type Tables = ReadonlyMap<string, TablePlan>;

const isCalculated = ({ type, entry }: FieldPlan) =>
  entry.action !== "skip" && (type === "formula" || type === "lookup");

/** An id for each field that is unique over all tables. Only one that is so in the source can be named. */
function keysOf(tables: Tables): Map<FieldPlan, string> {
  const seen = new Map<string, number>();
  const all = [...tables.values()].flatMap(({ fields }) => [
    ...fields.values(),
  ]);
  const idOf = ({ source }: FieldPlan) => source.id.toLowerCase();
  for (const field of all)
    seen.set(idOf(field), (seen.get(idOf(field)) ?? 0) + 1);
  return new Map(
    all.map((field, i) => [
      field,
      seen.get(idOf(field)) === 1 ? idOf(field) : `#${i}`,
    ]),
  );
}

/**
 * Judges the calculated fields among those that come and tells which of them cannot be calculated: they name
 * something that does not come, make no sense, need each other or read one like that.
 */
export function planCalculations(tables: Tables): {
  calculations: Calculations;
  lost: Set<FieldPlan>;
} {
  const keys = keysOf(tables);
  const byKey = new Map(Array.from(keys, ([field, key]) => [key, field]));
  const fieldIn = (table: string | null | undefined, id: string) => {
    const field = tables.get(table ?? "")?.fields.get(id);
    return field && field.entry.action !== "skip" ? field : undefined;
  };
  const describe = (field: FieldPlan): PlannedField | null => {
    const { source, type, target, entry } = field;
    const table = entry.table!;
    const planned: PlannedField = {
      ...{ id: keys.get(field)!, tableId: table, baseId: "", version: 0 },
      ...{ name: source.name, type, link: null, lookup: null, formula: null },
      format:
        type === "number" || type === "formula"
          ? (((target ?? source).format ?? null) as NumberFormat | null)
          : null,
    };
    if (type === "link" && linksInside(source)) {
      const { multiple, table: tableId } = source.link;
      planned.link = {
        kind: "entry",
        multiple: target?.link?.multiple ?? multiple,
        target: { baseId: "", tableId, fieldId: null },
      };
    } else if (type === "lookup") {
      const { link, aggregation, field: read } = source.lookup!;
      const through = fieldIn(table, link);
      if (through?.type !== "link" || !aggregation) return null;
      const linked = through.source.link!.table!;
      const found = read == null ? undefined : fieldIn(linked, read);
      if (aggregation !== "count" && !found) return null;
      planned.lookup = {
        linkFieldId: keys.get(through)!,
        aggregation,
        target:
          aggregation === "count" || !found
            ? null
            : {
                ...{ baseId: "", tableId: linked, type: found.type },
                fieldId: keys.get(found)!,
              },
      };
    } else if (type === "formula") {
      planned.formula = {
        source: source.formula!,
        ...{ result: null, stored: false, bases: [], uses: [] },
      };
    }
    return planned;
  };

  const lost = new Set<FieldPlan>();
  let planned: PlannedField[] = [];
  let formulas = 0;
  for (const field of keys.keys()) {
    if (field.entry.action === "skip") continue;
    const isTooMany =
      field.type === "formula" && ++formulas > MAX_BASE_FORMULAS;
    const found = isTooMany ? null : describe(field);
    if (found) planned.push(found);
    else lost.add(field);
  }
  // What each reads shows without its results, which fit everywhere as long as they are not known.
  const schema = new FormulaSchema(planned);
  const uses = new Map<string, string[]>();
  planned = planned.filter((field) => {
    const { id, tableId, lookup } = field;
    if (lookup) {
      const { linkFieldId, target } = lookup;
      uses.set(id, [linkFieldId, ...(target ? [target.fieldId] : [])]);
    }
    if (!field.formula) return true;
    const loaded = loadFormula(field.formula.source, { schema, tableId });
    if (!loaded.ok) {
      lost.add(byKey.get(id)!);
      return false;
    }
    field.formula.uses = [
      ...new Set(loaded.formula.uses.map(({ fieldId }) => fieldId)),
    ];
    uses.set(id, field.formula.uses);
    return true;
  });
  const { unfit } = resettleFormulas(planned, new Set(uses.keys()));
  for (const id of unfit) lost.add(byKey.get(id)!);
  const readers = new Map<string, string[]>();
  for (const [reader, read] of uses) {
    for (const id of read) {
      const all = readers.get(id);
      if (all) all.push(reader);
      else readers.set(id, [reader]);
    }
  }
  // A set also yields what is added on the way.
  for (const field of lost) {
    for (const reader of readers.get(keys.get(field)!) ?? []) {
      lost.add(byKey.get(reader)!);
    }
  }

  const known = new Map(planned.map((field) => [field.id, field]));
  const places = new Map<string, number>();
  const placeOf = (key: string): number => {
    const found = places.get(key);
    if (found !== undefined) return found;
    // Nothing in a circle is left once the lost ones are known.
    places.set(key, 0);
    const place = Math.max(-1, ...(uses.get(key) ?? []).map(placeOf)) + 1;
    places.set(key, place);
    return place;
  };
  const all = once(
    () =>
      new FormulaSchema(
        Array.from(keys, ([{ source, entry }, id]): PlannedField => ({
          ...{ id, tableId: entry.table!, baseId: "", version: 0 },
          ...{ name: source.name, format: null, lookup: null, formula: null },
          ...(linksInside(source)
            ? {
                type: "link",
                link: {
                  ...{ kind: "entry", multiple: source.link.multiple },
                  target: {
                    ...{ baseId: "", tableId: source.link.table },
                    fieldId: null,
                  },
                },
              }
            : { type: "text", link: null }),
        })),
      ),
  );
  const placeIn = (field: FieldPlan) => ({
    schema,
    tableId: field.entry.table!,
  });
  const isIn = (field: FieldPlan) =>
    isCalculated(field) && !lost.has(field) && known.has(keys.get(field)!);
  const calculations: Calculations = {
    place: (field) => placeOf(keys.get(field)!),
    formula(field) {
      if (field.type !== "formula" || !isIn(field)) return null;
      const loaded = loadFormula(field.source.formula!, placeIn(field));
      return loaded.ok ? loaded.formula : null;
    },
    format(field) {
      const { format = null } = field.source;
      const result = known.get(keys.get(field)!)?.formula?.result;
      const item = result?.kind === "list" ? result.of : result;
      const own = item?.kind === "number" ? item.format : null;
      return isDeepStrictEqual(format, own)
        ? null
        : (format as NumberFormat | null);
    },
    translate: (field, targetOf) =>
      isIn(field)
        ? copyFormula(field.source.formula!, placeIn(field), (id) => {
            const read = byKey.get(id);
            return read ? targetOf(read) : null;
          })
        : null,
    show: ({ source, entry }) =>
      showFormula(source.formula!, { schema: all(), tableId: entry.table! }),
    reads: (field) =>
      (uses.get(keys.get(field)!) ?? []).flatMap((id) => byKey.get(id) ?? []),
  };
  return { calculations, lost };
}

function once<T>(make: () => T): () => T {
  let made: { value: T } | undefined;
  return () => (made ??= { value: make() }).value;
}
