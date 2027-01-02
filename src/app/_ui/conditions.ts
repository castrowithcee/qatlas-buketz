import {
  isFilterGroup,
  type BaseCondition,
  type BaseFilter,
  type BaseFilterGroup,
} from "@/lib/bases/entry-filter";
import {
  MAX_CONDITION_VALUES,
  type BaseComparison,
  type BaseMatch,
} from "@/lib/bases/rules";
import type { IconName } from "./icons";
import type { PeopleChoice } from "./people-search";
import { pickedName } from "./picked-people";

/** Filters made of conditions, which menus, chips and the sheet edit alike. */

export type ConditionValue = string | number | boolean | null;
export type Comparison = BaseComparison | "empty" | "filled";

export type ConditionField = {
  id: string;
  name: string;
  icon: IconName;
  /** What a value is typed as, or that it is one of `options`. */
  kind: "text" | "number" | "date" | "choice";
  /** In the order they are offered, the first one is preset. */
  comparisons: Comparison[];
  options: {
    value: ConditionValue;
    name: string;
    color?: string;
    icon?: string | null;
  }[];
  /** The options are the accounts whose names are known, apart from the one for oneself. All others are searched. */
  people?: Omit<PeopleChoice, "known">;
};

/** Where a condition stands. `at` null: behind the others there. */
export type ConditionPlace = {
  /** The place of its group in the filter; one that does not exist yet stands last. */
  group: number | null;
  at: number | null;
};

const EMPTY: Record<"empty" | "filled", string> = {
  empty: "ist leer",
  filled: "ist nicht leer",
};
const WORDS: Record<
  ConditionField["kind"],
  Partial<Record<BaseComparison, string>>
> = {
  text: { contains: "enthält", eq: "ist", ne: "ist nicht" },
  number: {
    eq: "genau",
    gte: "ab",
    lte: "bis",
    gt: "über",
    lt: "unter",
    ne: "nicht",
  },
  date: {
    eq: "genau",
    gte: "ab",
    lte: "bis",
    gt: "nach",
    lt: "vor",
    ne: "nicht",
  },
  choice: { eq: "ist", ne: "ist nicht" },
};

export const MATCH_WORDS: Record<BaseMatch, string> = {
  all: "und",
  any: "oder",
};
export const NO_CONDITIONS: BaseFilter = { match: "all", conditions: [] };

export const comparisonName = (
  kind: ConditionField["kind"],
  comparison: Comparison,
) =>
  comparison === "empty" || comparison === "filled"
    ? EMPTY[comparison]
    : (WORDS[kind][comparison] ?? comparison);

export const takesValues = (comparison: Comparison) =>
  comparison !== "empty" && comparison !== "filled";
/** One of several values is enough for these. */
export const takesSeveral = (comparison: Comparison) =>
  comparison === "eq" || comparison === "ne" || comparison === "contains";

/** How the menus speak of a condition: comparing with nothing is one of its own. */
export function readComparison({ comparison, values }: BaseCondition): {
  comparison: Comparison;
  values: ConditionValue[];
} {
  if (values.length === 1 && values[0] === null) {
    return { comparison: comparison === "ne" ? "filled" : "empty", values: [] };
  }
  return { comparison, values: values as ConditionValue[] };
}

/** Null while a value is missing. */
export function conditionOf(
  fieldId: string,
  comparison: Comparison,
  values: ConditionValue[],
): BaseCondition | null {
  if (comparison === "empty" || comparison === "filled") {
    return {
      fieldId,
      comparison: comparison === "empty" ? "eq" : "ne",
      values: [null],
    };
  }
  const most = takesSeveral(comparison) ? MAX_CONDITION_VALUES : 1;
  return values.length === 0
    ? null
    : { fieldId, comparison, values: values.slice(0, most) };
}

/** The typed text as a value, null when it is none. */
export function typedValue(
  kind: ConditionField["kind"],
  text: string,
): ConditionValue {
  if (kind !== "number") return text;
  const number = Number(text.replace(",", "."));
  return Number.isFinite(number) ? number : null;
}

export function valueName(
  {
    kind,
    options,
    people,
  }: Pick<ConditionField, "kind" | "options" | "people">,
  value: ConditionValue,
): string {
  const known = options.find((option) => option.value === value);
  if (known) return known.name;
  if (value === null) return "leer";
  // The page does not know them before it is loaded with the filter.
  if (people) return pickedName(String(value));
  if (kind === "choice") return "Unbekannt";
  if (kind === "date") {
    return String(value).slice(0, 10).split("-").reverse().join(".");
  }
  return kind === "number"
    ? String(value).replace(".", ",")
    : String(value).replace(/\s+/g, " ");
}

/** What a condition asks for, to be read behind the name of its field. */
export function conditionText(field: ConditionField, condition: BaseCondition) {
  const { comparison, values } = readComparison(condition);
  const word = comparisonName(field.kind, comparison);
  if (!takesValues(comparison)) return word;
  const names = values.map((value) => valueName(field, value)).join(", ");
  return comparison === "eq" && field.kind === "choice"
    ? names
    : `${word} ${names}`;
}

export const wordsOf = (fields: ConditionField[], condition: BaseCondition) => {
  const field = fields.find(({ id }) => id === condition.fieldId);
  return field && { field, text: conditionText(field, condition) };
};

/** A group in one line, such as "Art Buch oder Preis bis 11". */
export const groupText = (fields: ConditionField[], group: BaseFilterGroup) =>
  group.conditions
    .flatMap((condition) => wordsOf(fields, condition) ?? [])
    .map(({ field, text }) => `${field.name} ${text}`)
    .join(` ${MATCH_WORDS[group.match]} `);

/** All of it in one line, empty without any condition. */
export const filterText = (
  fields: ConditionField[],
  { match, conditions }: BaseFilter,
) =>
  conditions
    .map((part) =>
      isFilterGroup(part)
        ? `(${groupText(fields, part)})`
        : groupText(fields, { match, conditions: [part] }),
    )
    .join(` ${MATCH_WORDS[match]} `);

const listOf = (filter: BaseFilter, group: number | null) => {
  if (group === null) return filter.conditions;
  const part = filter.conditions[group];
  return part && isFilterGroup(part) ? part.conditions : [];
};

export function conditionAt(
  filter: BaseFilter,
  { group, at }: ConditionPlace,
): BaseCondition | undefined {
  const part = at === null ? undefined : listOf(filter, group)[at];
  return part && !isFilterGroup(part) ? part : undefined;
}

/** Where a condition that is added at this place will stand. */
export const placeOf = (
  filter: BaseFilter,
  { group, at }: ConditionPlace,
): ConditionPlace => ({ group, at: at ?? listOf(filter, group).length });

/** The filter with this condition at the place, without it for null. A group ends with its last one. */
export function setCondition(
  filter: BaseFilter,
  place: ConditionPlace,
  condition: BaseCondition | null,
): BaseFilter {
  const at = placeOf(filter, place).at!;
  const changed = <T>(list: T[]) => {
    const next: (T | BaseCondition)[] = [...list];
    next.splice(at, 1, ...(condition ? [condition] : []));
    return next;
  };
  if (place.group === null) {
    return { ...filter, conditions: changed(filter.conditions) };
  }
  const part = filter.conditions[place.group];
  const isGroup = part !== undefined && isFilterGroup(part);
  const conditions = changed(isGroup ? part.conditions : []);
  const next = [...filter.conditions];
  next.splice(
    place.group,
    1,
    ...(conditions.length > 0
      ? [
          {
            // A group that joins like all around it would change nothing.
            match: isGroup
              ? part.match
              : filter.match === "all"
                ? ("any" as const)
                : ("all" as const),
            conditions,
          },
        ]
      : []),
  );
  return { ...filter, conditions: next };
}

export function setMatch(
  filter: BaseFilter,
  group: number | null,
  match: BaseMatch,
): BaseFilter {
  if (group === null) return { ...filter, match };
  return {
    ...filter,
    conditions: filter.conditions.map((part, at) =>
      at === group && isFilterGroup(part) ? { ...part, match } : part,
    ),
  };
}

export const withoutPart = (filter: BaseFilter, at: number): BaseFilter => ({
  ...filter,
  conditions: filter.conditions.filter((_part, index) => index !== at),
});
