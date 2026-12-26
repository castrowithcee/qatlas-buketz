import {
  checkFieldValue,
  isCalendarDate,
  type BaseFieldType,
  type CheckedValue,
  type FieldValue,
  holdsNoValue,
} from "@/lib/fields/value";
import {
  comparedAs,
  isMoment,
  UUID,
  type ComparedAs,
  type EntryField,
} from "./entry";
import { daysOf } from "./periods";
import {
  BASE_COMPARISONS,
  MAX_CONDITION_VALUES,
  MAX_CONDITIONS,
  type BaseComparison,
  type BaseInterval,
  type BaseMatch,
} from "./rules";

/**
 * What a filter over the entries of a table may ask for, as app.base_filter_sql takes it. Without
 * database access, so client components can use it too.
 */

export type BaseCondition = {
  fieldId: string;
  comparison: BaseComparison;
  /**
   * eq: one of them, ne: none of them, contains: one of the texts in it. null is the empty value,
   * for eq and ne alone. The others take exactly one value.
   */
  values: unknown[];
};
export type BaseFilterGroup = {
  match: BaseMatch;
  conditions: BaseCondition[];
};
/** A group without conditions counts as left out. */
export type BaseFilter = {
  match: BaseMatch;
  conditions: (BaseCondition | BaseFilterGroup)[];
};
/** besides: it has a value that is none of these. Only for the rest of the groups of a chart. */
type GroupCondition = Omit<BaseCondition, "comparison"> & {
  comparison: BaseComparison | "besides";
};
export type CheckedCondition = {
  field: string;
  op: GroupCondition["comparison"];
  values: FieldValue[];
};
export type CheckedFilter =
  | CheckedCondition[]
  | {
      match: BaseMatch;
      conditions: (
        CheckedCondition | { match: BaseMatch; conditions: CheckedCondition[] }
      )[];
    };

export const isFilterGroup = (
  part: BaseCondition | BaseFilterGroup,
): part is BaseFilterGroup => "conditions" in part;
/** All conditions of a filter, those of its groups included. */
export const filterConditions = (filter: BaseCondition[] | BaseFilter) =>
  Array.isArray(filter)
    ? filter
    : filter.conditions.flatMap((part) =>
        isFilterGroup(part) ? part.conditions : part,
      );

export type InvalidQuery = {
  status: "invalid";
  /** The part of the query it is about. */
  field:
    | "filter"
    | "sort"
    | "fields"
    | "cursor"
    | "groupBy"
    | "interval"
    | "summarize"
    | "chart";
  message: string;
};
/** The formulas that the query needs for all entries take longer than one call may. */
export type TooSlowQuery = { status: "too_slow" };
export const invalidQuery = (
  field: InvalidQuery["field"],
  message: string,
): InvalidQuery => ({ status: "invalid", field, message });
export const namedInvalid = (
  field: InvalidQuery["field"],
  key: string,
  message: string,
) => invalidQuery(field, `'${key.slice(0, 50)}': ${message}`);
export const NOT_A_FIELD = "Not a field of this table.";

/** What has a smaller and a larger value. */
export const isOrdered = (type: BaseFieldType) =>
  type === "number" || type === "date" || isMoment(type);
const TEXT_TYPES: readonly BaseFieldType[] = [
  "text",
  "long_text",
  "url",
  "email",
];

/** What a value of this type can be compared by. Null is a lookup or a formula of something hidden. */
export function comparisonsOf(
  as: Pick<ComparedAs, "type" | "list"> | null,
): BaseComparison[] {
  return BASE_COMPARISONS.filter((comparison) =>
    !as || comparison === "eq" || comparison === "ne"
      ? true
      : as.list
        ? false
        : comparison === "contains"
          ? TEXT_TYPES.includes(as.type)
          : isOrdered(as.type),
  );
}

const MOMENT =
  /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** A day, or a time as exact as the API tells it. */
function checkMoment(raw: unknown): CheckedValue {
  if (raw === null) return { ok: true, value: null };
  if (typeof raw === "string") {
    if (isCalendarDate(raw)) return { ok: true, value: raw };
    const time = new Date(raw);
    if (
      isCalendarDate(MOMENT.exec(raw)?.[1] ?? "") &&
      !Number.isNaN(time.getTime())
    ) {
      const value = time.toISOString();
      if (isCalendarDate(value.slice(0, 10))) return { ok: true, value };
    }
  }
  return {
    ok: false,
    message:
      "Expected a date as YYYY-MM-DD, or a time as ISO 8601 with its offset.",
  };
}

export function checkConditionValue(
  type: BaseFieldType,
  comparison: BaseComparison,
  raw: unknown,
  optionIds: ReadonlySet<string>,
): CheckedValue {
  if (isMoment(type)) return checkMoment(raw);
  if (type === "link") {
    // An id that is hidden or does not exist only finds nothing.
    return raw === null || (typeof raw === "string" && UUID.test(raw))
      ? { ok: true, value: raw && raw.toLowerCase() }
      : { ok: false, message: "Expected the id of what the field links to." };
  }
  if (type === "file") {
    return raw === null
      ? { ok: true, value: null }
      : {
          ok: false,
          message:
            "A field with files takes only null, which stands for no file.",
        };
  }
  const asType: BaseFieldType =
    comparison === "contains"
      ? "text"
      : type === "multi_select"
        ? "single_select"
        : type === "created_by" || type === "updated_by"
          ? "person"
          : type;
  return checkFieldValue(asType, raw, {
    optionIds,
    // An account that is gone only finds nothing.
    accountIds: new Set(
      typeof raw === "string" && UUID.test(raw) ? [raw.toLowerCase()] : [],
    ),
  });
}

/**
 * Checks the conditions, all of which an entry has to meet. optionIds has inactive options too, by
 * the field that has them. Of a lookup or a formula of something hidden nothing tells what a value should be.
 */
export function checkConditions(
  conditions: GroupCondition[],
  fields: EntryField[],
  optionIds: ReadonlyMap<string, ReadonlySet<string>>,
): InvalidQuery | { status: "ok"; conditions: CheckedCondition[] } {
  if (conditions.length > MAX_CONDITIONS) {
    return invalidQuery("filter", `At most ${MAX_CONDITIONS} conditions.`);
  }
  const checked: CheckedCondition[] = [];
  for (const { fieldId, comparison, values: raw } of conditions) {
    const invalid = (message: string) =>
      namedInvalid("filter", fieldId, message);
    const field = fields.find(({ id }) => id === fieldId.toLowerCase());
    if (!field) return invalid(NOT_A_FIELD);
    if (holdsNoValue(field.type)) return invalid("A button holds no value.");
    const as = comparedAs(field);
    const takesNull = comparison === "eq" || comparison === "ne";
    const isBesides = comparison === "besides";
    if (as && !isBesides && !comparisonsOf(as).includes(comparison)) {
      return invalid(
        as.list
          ? `A list has no '${comparison}'.`
          : `A field of type ${as.type} has no '${comparison}'.`,
      );
    }
    const most =
      takesNull || isBesides || comparison === "contains"
        ? MAX_CONDITION_VALUES
        : 1;
    if (raw.length === 0 || raw.length > most) {
      return invalid(
        most === 1
          ? `'${comparison}' takes one value.`
          : `'${comparison}' takes 1 to ${most} values.`,
      );
    }
    const values: FieldValue[] = [];
    for (const entry of raw) {
      const value: CheckedValue = as
        ? checkConditionValue(
            as.type,
            isBesides ? "eq" : comparison,
            entry,
            optionIds.get(as.fieldId) ?? new Set(),
          )
        : { ok: true, value: entry === null ? null : false };
      if (!value.ok) return invalid(value.message);
      if (value.value === null && !takesNull) {
        return invalid(`'${comparison}' needs a value that is not empty.`);
      }
      values.push(value.value);
    }
    checked.push({ field: field.id, op: comparison, values });
  }
  return { status: "ok", conditions: checked };
}

/** The same for a filter with "and" and "or". */
export function checkFilter(
  filter: BaseCondition[] | BaseFilter,
  fields: EntryField[],
  optionIds: ReadonlyMap<string, ReadonlySet<string>>,
): InvalidQuery | { status: "ok"; filter: CheckedFilter } {
  const checked = checkConditions(filterConditions(filter), fields, optionIds);
  if (checked.status !== "ok") return checked;
  const all = checked.conditions;
  if (Array.isArray(filter)) return { status: "ok", filter: all };
  const rest = [...all];
  return {
    status: "ok",
    filter: {
      match: filter.match,
      conditions: filter.conditions.map((part) =>
        isFilterGroup(part)
          ? {
              match: part.match,
              conditions: rest.splice(0, part.conditions.length),
            }
          : rest.shift()!,
      ),
    },
  };
}

/** What summarizeBaseEntries and readBaseChart tell a group by, null for the entries without a value. */
export type GroupedValue = string | number | boolean | null;
/** A group of entries as summarizeBaseEntries or readBaseChart forms and tells it. */
export type BaseGroupValue = {
  fieldId: string;
  /** Of a date or a time, a day without it. */
  interval?: BaseInterval;
} & (
  | { value: GroupedValue }
  /** The rest of a chart, by the values that stand on their own, of which chartGroup makes it. */
  | { besides: Exclude<GroupedValue, null>[] }
);

/** The group of the entries behind a part of readBaseChart, by all parts that it is one of. */
export const chartGroup = <
  Part extends { value: GroupedValue; combined?: number },
>(
  { fieldId, interval }: Pick<BaseGroupValue, "fieldId" | "interval">,
  parts: Part[],
  { value, combined }: Part,
): BaseGroupValue => ({
  fieldId,
  interval,
  ...(combined
    ? { besides: parts.flatMap((part) => part.value ?? []) }
    : { value }),
});

/** The conditions that exactly the entries of the group meet. */
export function groupConditions(
  field: EntryField,
  { fieldId, interval = "day", ...group }: BaseGroupValue,
): GroupCondition[] {
  const type = comparedAs(field)?.type;
  const isPeriod = type && (type === "date" || isMoment(type));
  if ("besides" in group) {
    const { besides } = group;
    if (!isPeriod) return [{ fieldId, comparison: "besides", values: besides }];
    // Only earlier ones do not stand on their own.
    const oldest = besides.map(String).sort()[0] ?? "";
    const first = daysOf(oldest, interval)?.[0] ?? "";
    return [{ fieldId, comparison: "lt", values: [first] }];
  }
  const { value } = group;
  if (interval === "day" || typeof value !== "string" || !isPeriod) {
    return [{ fieldId, comparison: "eq", values: [value] }];
  }
  const [first, last] = daysOf(value, interval) ?? ["", ""];
  return [
    { fieldId, comparison: "gte", values: [first] },
    { fieldId, comparison: "lte", values: [last] },
  ];
}
