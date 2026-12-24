import { isDeepStrictEqual } from "node:util";
import {
  formulaPieces,
  FormulaSchema,
  isNumeric,
  loadFormula,
  orderCalculations,
  withFormat,
  type FieldUse,
  type Formula,
  type FormulaError,
  type FormulaErrorCode,
  type FormulaField,
  type FormulaPlace,
  type FormulaType,
} from "@/lib/formulas";
import { holdsNoValue, type BaseFieldType } from "@/lib/fields/value";
import { isOrdered } from "./entry-filter";
import type { BaseFieldLookup } from "./fields";
import type { LookupAggregation } from "./rules";

/**
 * What a change of a field makes of the formulas and lookups that depend on it. Without database
 * access: the fields come from app.base_formula_fields.
 *
 * Over a link only a formula that is kept in its entries can be read, by another formula as by a
 * lookup. Such a one depends on nothing but its own entry, so nothing ever leads over several bases.
 */

export type StoredFormula = {
  /** With the ids of the fields. */
  source: string;
  /** As calculated, whatever format the field has. */
  result: FormulaType | null;
  /** Whether its values are kept in the entries. */
  stored: boolean;
  /** The bases of all that it depends on. */
  bases: string[];
  /** The ids of the fields it names, links on the way included. */
  uses: string[];
};

export type PlannedField = FormulaField & {
  baseId: string;
  version: number;
  /** Null for every other type and for a formula whose text the reader may not see. */
  formula: StoredFormula | null;
  /** In a personal area that the actor does not see. Only among all fields, whoever sees them. */
  concealed?: boolean;
};

export function schemaOf(fields: PlannedField[]): FormulaSchema {
  for (const field of fields) {
    if (field.type === "formula") field.result = field.formula?.result ?? null;
  }
  return new FormulaSchema(fields);
}

/** What each aggregation can be made of. */
export const FITS: Record<
  Exclude<LookupAggregation, "count">,
  (type: BaseFieldType) => boolean
> = {
  sum: (type) => type === "number",
  average: (type) => type === "number",
  min: isOrdered,
  max: isOrdered,
  // No chain: what a lookup reads never depends on other links.
  list: (type) =>
    type !== "link" &&
    type !== "lookup" &&
    type !== "file" &&
    !holdsNoValue(type),
};

/** Whether a lookup can make this of the results of a formula. */
export function fitsResult(
  aggregation: BaseFieldLookup["aggregation"],
  result: FormulaType | null,
): boolean {
  switch (aggregation) {
    case "sum":
    case "average":
      return result?.kind === "number";
    case "min":
    case "max":
      return result?.kind === "number" || result?.kind === "date";
    default:
      return result !== null;
  }
}

/** The first formula that is read over a link although it is not kept. */
export const unstoredUse = (
  uses: FieldUse[],
  fields: ReadonlyMap<string, PlannedField>,
): PlannedField | undefined =>
  uses
    .filter(({ via }) => via.length > 0)
    .map(({ fieldId }) => fields.get(fieldId))
    .find((field) => field?.type === "formula" && !field.formula?.stored);

/** An error where the text names the field, of the whole text when that is hard to tell. */
export function errorAt(
  source: string,
  place: FormulaPlace,
  fieldId: string | null,
  code: FormulaErrorCode,
  message: string,
): FormulaError {
  const piece = formulaPieces(source, place).find(
    (one) =>
      one.kind === "field" && one.path.some((step) => step.fieldId === fieldId),
  );
  const { start, end } = piece ?? { start: 0, end: source.length };
  return { code, start, end, message };
}

export type FormulaPlan = {
  /** What differs from before, with the version of the field it was made for. */
  writes: (StoredFormula & { id: string; version: number })[];
  /** Whether values that are kept in the entries of the table no longer count or have to go. */
  outdates: boolean;
};

export type SettledFormulas =
  | ({ status: "ok" } & FormulaPlan)
  /** The formula of the changed field does not fit what it reads. */
  | { status: "unfit" }
  /** It results in no number, but the field has a format. */
  | { status: "unfit_format" }
  /** Each reads the next, the first is the changed field if it is among them. */
  | { status: "cycle" | "too_deep"; fieldIds: string[] }
  /** Formulas and lookups that would no longer work. */
  | { status: "in_use"; fieldIds: string[] };

/**
 * Puts the changed field in the place of the one with its id, or adds it, and finds out what becomes
 * of everything that depends on it. fields are all that these can reach, whoever sees them, and are
 * changed. Of the formula of the changed field only the source matters.
 */
export function settleFormulas(
  fields: PlannedField[],
  changed: PlannedField,
): SettledFormulas {
  const before = fields.find(({ id }) => id === changed.id);
  if (
    before &&
    before.formula?.source === changed.formula?.source &&
    isDeepStrictEqual(
      [before.format, before.link],
      [changed.format, changed.link],
    )
  ) {
    return { status: "ok", writes: [], outdates: false };
  }
  const all = fields.filter((field) => field !== before).concat(changed);
  const byId = new Map(all.map((field) => [field.id, field]));
  const schema = schemaOf(all);
  // Kept values change with the formulas they come from. With a mere format they change only where it
  // becomes part of a text.
  const outdated = new Set<string>();
  const retyped = new Set<string>();
  if (!changed.formula) {
    retyped.add(changed.id);
    // The same number of an entry is another one in a formula.
    if (isPercent(before?.format) !== isPercent(changed.format)) {
      outdated.add(changed.id);
    }
  } else if (before?.formula?.source !== changed.formula.source) {
    outdated.add(changed.id);
  }
  const load = ({ tableId, formula }: PlannedField) =>
    loadFormula(formula!.source, { schema, tableId });

  if (changed.formula) {
    const loaded = load(changed);
    if (!loaded.ok) return { status: "unfit" };
    changed.formula = { ...changed.formula, uses: usesOf(loaded.formula) };
  }

  const { reads, order } = orderReads(all);
  if (!order.ok) {
    const { problem, fieldIds: ids } = order;
    const at = Math.max(0, ids.indexOf(changed.id));
    return {
      status: problem,
      fieldIds:
        problem === "cycle" ? [...ids.slice(at), ...ids.slice(0, at)] : ids,
    };
  }

  const affected = new Set([changed.id]);
  const writes: FormulaPlan["writes"] = [];
  const broken: string[] = [];
  let outdates = false;
  for (const id of order.order) {
    if (id !== changed.id && !reads.get(id)!.some((one) => affected.has(one))) {
      continue;
    }
    affected.add(id);
    const field = byId.get(id)!;
    const { formula, lookup } = field;
    if (formula) {
      const loaded = load(field);
      if (!loaded.ok || unstoredUse(loaded.formula.uses, byId)) {
        if (id === changed.id) return { status: "unfit" };
        broken.push(id);
        continue;
      }
      const next = describe(loaded.formula, byId);
      if (field.format && !isNumeric(next.result)) {
        if (id === changed.id) return { status: "unfit_format" };
        // Without a result it reads something that is gone, which is no reason to hold up anything.
        if (next.result) {
          broken.push(id);
          continue;
        }
      }
      const reader = id === changed.id ? before : field;
      const old = reader?.formula;
      if (
        next.uses.some(
          (one) =>
            outdated.has(one) ||
            (loaded.formula.writesNumbers && retyped.has(one)),
        )
      ) {
        outdated.add(id);
      }
      const shown = [
        withFormat(old?.result ?? null, reader?.format ?? null),
        withFormat(next.result, field.format),
      ] as const;
      if (!isDeepStrictEqual(...shown)) {
        retyped.add(id);
        // It is kept as it is shown.
        if (shown.map(isPercentResult).includes(true)) outdated.add(id);
      }
      if (next.stored ? outdated.has(id) : old?.stored) outdates = true;
      field.formula = next;
      field.result = next.result;
      if (!isDeepStrictEqual(sorted(next), old && sorted(old))) {
        writes.push({ id, version: field.version, ...next });
      }
    } else if (lookup?.target) {
      if (!fitsTarget(lookup, byId)) broken.push(id);
    }
  }
  return broken.length > 0
    ? { status: "in_use", fieldIds: broken }
    : { status: "ok", writes, outdates };
}

/**
 * What becomes of formulas and lookups that are available again after something they depend on was
 * restored. Meanwhile the rest of it may have changed without regard to them, so some may no longer
 * fit. Returns those, and what the others result in now where that differs.
 */
export function resettleFormulas(
  fields: PlannedField[],
  ids: ReadonlySet<string>,
): { writes: FormulaPlan["writes"]; unfit: string[] } {
  const byId = new Map(fields.map((field) => [field.id, field]));
  const schema = schemaOf(fields);
  const writes: FormulaPlan["writes"] = [];
  const unfit = new Set<string>();
  let { reads, order } = orderReads(fields);
  while (!order.ok) {
    // Each was fine as long as the others were not there.
    const tangled = order.fieldIds.filter((id) => ids.has(id));
    if (tangled.length === 0) {
      throw new Error(`The formulas of a table are ${order.problem}`);
    }
    for (const id of tangled) unfit.add(id);
    ({ reads, order } = orderReads(fields.filter(({ id }) => !unfit.has(id))));
  }
  for (const id of order.order) {
    const field = byId.get(id)!;
    const { formula, lookup, tableId } = field;
    if (!ids.has(id)) continue;
    // What reads an unfit one lacks it, and may fit once that is changed.
    if (reads.get(id)!.some((one) => unfit.has(one))) continue;
    if (lookup) {
      if (!fitsTarget(lookup, byId)) unfit.add(id);
      continue;
    }
    if (!formula) continue;
    const loaded = loadFormula(formula.source, { schema, tableId });
    const next =
      loaded.ok && !unstoredUse(loaded.formula.uses, byId)
        ? describe(loaded.formula, byId)
        : null;
    if (!next || (field.format && next.result && !isNumeric(next.result))) {
      unfit.add(id);
      continue;
    }
    field.formula = next;
    field.result = next.result;
    if (!isDeepStrictEqual(sorted(next), sorted(formula))) {
      writes.push({ id, version: field.version, ...next });
    }
  }
  return { writes, unfit: [...unfit] };
}

/**
 * Parts the fields from the formulas and lookups in personal areas of others that depend on this one. They
 * must not hold up a change that is made elsewhere, nor may its refusal tell of them. Nothing else reads
 * them, because what is read over a link depends on nothing but its own entry.
 */
export function withoutConcealed(
  fields: PlannedField[],
  changedId: string,
): { fields: PlannedField[]; concealed: string[] } {
  const reads = readsOf(fields);
  const dependent = new Set([changedId]);
  for (let before = 0; before !== dependent.size;) {
    before = dependent.size;
    for (const [id, ids] of reads) {
      if (ids.some((one) => dependent.has(one))) dependent.add(id);
    }
  }
  const isAside = ({ id, concealed }: PlannedField) =>
    !!concealed && id !== changedId && dependent.has(id);
  return {
    fields: fields.filter((field) => !isAside(field)),
    concealed: fields.filter(isAside).map(({ id }) => id),
  };
}

/** What each formula and lookup reads. */
function readsOf(fields: PlannedField[]): Map<string, string[]> {
  const reads = new Map<string, string[]>();
  for (const { id, formula, lookup } of fields) {
    if (formula) reads.set(id, formula.uses);
    else if (lookup) {
      const { linkFieldId, target } = lookup;
      reads.set(id, [linkFieldId, ...(target ? [target.fieldId] : [])]);
    }
  }
  return reads;
}

/** With an order in which every one comes after what it reads. */
function orderReads(fields: PlannedField[]) {
  const reads = readsOf(fields);
  const order = orderCalculations(
    Array.from(reads, ([fieldId, ids]) => ({ fieldId, reads: ids })),
  );
  return { reads, order };
}

function fitsTarget(
  { aggregation, target }: Pick<BaseFieldLookup, "aggregation" | "target">,
  fields: ReadonlyMap<string, PlannedField>,
): boolean {
  const read = target && fields.get(target.fieldId);
  if (!read || !aggregation || aggregation === "count") return true;
  return read.type === "formula"
    ? !!read.formula?.stored && fitsResult(aggregation, read.formula.result)
    : FITS[aggregation](read.type);
}

/**
 * What becomes of the formulas and lookups that depend on a field when it gets another type. unfit are those
 * that no longer work by themselves, unavailable these and what depends on them.
 */
export function retypeField(
  fields: PlannedField[],
  fieldId: string,
  { type, format }: Pick<PlannedField, "type" | "format">,
): ReturnType<typeof resettleFormulas> & { unavailable: string[] } {
  const { reads } = orderReads(fields);
  /** These and all that depends on them. */
  const withReaders = (ids: string[]) => {
    const found = new Set(ids);
    // A set also yields what is added on the way.
    for (const id of found) {
      for (const [reader, read] of reads) {
        if (read.includes(id)) found.add(reader);
      }
    }
    return found;
  };
  for (const field of fields) {
    if (field.id === fieldId) Object.assign(field, { type, format });
    const target = field.lookup?.target;
    if (target?.fieldId === fieldId) target.type = type;
  }
  const settled = resettleFormulas(fields, withReaders([fieldId]));
  return { ...settled, unavailable: [...withReaders(settled.unfit)] };
}

const isPercent = (format: PlannedField["format"] | undefined) =>
  format?.kind === "percent";

/** Whether its numbers are kept as they are shown, 5 for 5 %, and not as formulas read them, 0.05. */
export function isPercentResult(type: FormulaType | null): boolean {
  const item = type?.kind === "list" ? type.of : type;
  return item?.kind === "number" && isPercent(item.format);
}

const usesOf = ({ uses }: Formula) => [
  ...new Set(uses.map(({ fieldId }) => fieldId)),
];

const sorted = ({ bases, uses, ...rest }: StoredFormula) => ({
  ...rest,
  bases: [...bases].sort(),
  uses: [...uses].sort(),
});

function describe(
  formula: Formula,
  fields: ReadonlyMap<string, PlannedField>,
): StoredFormula {
  const uses = usesOf(formula);
  const read = uses.flatMap((id) => fields.get(id) ?? []);
  return {
    source: formula.stored,
    result: formula.type,
    stored:
      !formula.crossesEntries &&
      !formula.usesNow &&
      read.every((field) => field.type !== "formula" || field.formula?.stored),
    bases: [
      ...new Set(
        read.flatMap(({ baseId, lookup, formula: other }) => [
          baseId,
          ...(lookup?.target ? [lookup.target.baseId] : []),
          ...(other?.bases ?? []),
        ]),
      ),
    ],
    uses,
  };
}
