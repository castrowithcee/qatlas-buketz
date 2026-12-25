import { z } from "zod";
import { ME } from "@/app/_ui/display-options";
import { COLUMN_WIDTH } from "@/lib/views/rules";
import { holdsNoValue } from "@/lib/fields/value";
import { comparedAs, isMoment, type EntryField } from "./entry";
import {
  checkConditionValue,
  comparisonsOf,
  filterConditions,
  isFilterGroup,
  isOrdered,
  type BaseCondition,
  type BaseFilter,
} from "./entry-filter";
import type { BaseField } from "./fields";
import {
  BASE_COMPARISONS,
  BASE_INTERVALS,
  BASE_MATCHES,
  CARD_SIZES,
  CHART_KINDS,
  MAX_CHART_COLORS,
  MAX_CHART_GROUPS,
  MAX_CONDITION_VALUES,
  MAX_CONDITIONS,
  MAX_SORT_FIELDS,
  MAX_SUMMARY_FIELDS,
  type BaseInterval,
  type BaseViewPresentation,
} from "./rules";

/**
 * What a view of the entries of a table shows: fields by id, never by name. Without database access,
 * so client components can use it too.
 */

export const BASE_SUMMARIES = [
  "count",
  "sum",
  "average",
  "min",
  "max",
] as const;
/** count is the number of entries with a value. */
export type BaseSummary = (typeof BASE_SUMMARIES)[number];
/** Of the options as JSON. */
export const BASE_VIEW_OPTIONS_MAX_LENGTH = 30_000;

const fieldId = z.uuid().toLowerCase();
const conditionSchema = z
  .strictObject({
    fieldId,
    comparison: z.enum(BASE_COMPARISONS),
    values: z
      .array(
        z.union([
          // PostgreSQL stores neither of them.
          z
            .string()
            .refine((text) => !text.includes("\0") && text.isWellFormed()),
          z.number(),
          z.boolean(),
          z.null(),
        ]),
      )
      .min(1)
      .max(MAX_CONDITION_VALUES),
  })
  .refine(
    ({ comparison, values }) =>
      comparison === "eq" ||
      comparison === "ne" ||
      (!values.includes(null) &&
        (comparison === "contains" || values.length === 1)),
    { path: ["values"], message: "Not the values this comparison takes." },
  );
const conditions = <T extends z.ZodType>(part: T) =>
  z.array(part).max(MAX_CONDITIONS).default([]);
const match = z.enum(BASE_MATCHES);

export const baseFilterSchema = z
  .strictObject({
    match: match.default("all"),
    conditions: conditions(
      z.union([
        conditionSchema,
        z.strictObject({ match, conditions: conditions(conditionSchema) }),
      ]),
    ),
  })
  .refine((filter) => filterConditions(filter).length <= MAX_CONDITIONS, {
    message: `At most ${MAX_CONDITIONS} conditions.`,
  });

const groupSchema = z.strictObject({
  fieldId,
  interval: z.enum(BASE_INTERVALS).optional(),
  descending: z.boolean().optional(),
});
/** Its first group is the one of the view. */
const chartSchema = z.strictObject({
  kind: z.enum(CHART_KINDS),
  value: z.union([
    z.strictObject({ summary: z.literal("count") }),
    z.strictObject({ summary: z.enum(["sum", "average"]), fieldId }),
  ]),
  /** What a column, a bar or a line is divided by. */
  secondGroup: groupSchema.optional(),
});
export type ChartOptions = z.output<typeof chartSchema>;

const once = { message: "A field is named twice." };
export const baseViewOptionsSchema = z
  .strictObject({
    filter: baseFilterSchema.prefault({}),
    sort: z
      .array(z.strictObject({ fieldId, descending: z.boolean() }))
      .max(MAX_SORT_FIELDS)
      .refine(
        (sort) => new Set(sort.map((by) => by.fieldId)).size === sort.length,
        once,
      )
      .default([]),
    group: groupSchema.nullable().default(null),
    /**
     * What stands beside the name, null for all in the order of the fields. The cards of a gallery or a board
     * show two of them then.
     */
    fields: z
      .array(fieldId)
      .max(500)
      .refine((ids) => new Set(ids).size === ids.length, once)
      .nullable()
      .default(null),
    widths: z
      .record(fieldId, z.int().min(COLUMN_WIDTH.min).max(COLUMN_WIDTH.max))
      .default({}),
    summaries: z
      .record(fieldId, z.enum(BASE_SUMMARIES))
      .refine((all) => Object.keys(all).length <= MAX_SUMMARY_FIELDS, {
        message: `At most ${MAX_SUMMARY_FIELDS} fields.`,
      })
      .default({}),
    /** Left out for the first field with files in a gallery, and for no image on a board. */
    imageField: fieldId.optional(),
    /** Left out for "medium". */
    cardSize: z.enum(CARD_SIZES).optional(),
    /** Left out for the number of entries as columns. */
    chart: chartSchema.optional(),
  })
  .refine(
    (options) => JSON.stringify(options).length <= BASE_VIEW_OPTIONS_MAX_LENGTH,
    { message: `At most ${BASE_VIEW_OPTIONS_MAX_LENGTH} characters as JSON.` },
  );
export type BaseViewOptions = z.output<typeof baseViewOptionsSchema>;

/** What a field as listBaseFields tells it is compared, sorted and grouped as. */
export const entryField = ({
  id,
  type,
  lookup,
  formula,
}: Pick<BaseField, "id" | "type" | "lookup"> &
  Partial<Pick<BaseField, "formula">>): EntryField => ({
  id,
  type,
  lookup: lookup?.aggregation
    ? {
        aggregation: lookup.aggregation,
        fieldId: lookup.target?.fieldId ?? null,
        type: lookup.target?.type ?? null,
        result: lookup.target?.result,
      }
    : null,
  result: formula?.result ?? null,
  kept: formula?.kept ?? false,
});

const isPerson = (field: EntryField) =>
  ["person", "created_by", "updated_by"].includes(
    comparedAs(field)?.type ?? "",
  );
export const canSortBy = (field: EntryField) =>
  !holdsNoValue(field.type) && !comparedAs(field)?.list;
export const canGroupBy = (field: EntryField) =>
  canSortBy(field) && comparedAs(field)?.type !== "long_text";
/** Whether a board can have a column for each of its values: it has one at most, which can be set. */
export const canBeLanes = ({ type }: Pick<EntryField, "type">) =>
  type === "single_select" || type === "person";
/**
 * The options as a board shows them: its columns are the groups. Where these are not by a field that can be
 * its columns, it takes the first one that can, and there are no groups without any.
 */
export function withLanes(
  options: BaseViewOptions,
  fields: Pick<EntryField, "id" | "type">[],
  presentation: BaseViewPresentation,
): BaseViewOptions {
  if (presentation !== "board") return options;
  const lanes = fields.filter(canBeLanes);
  if (lanes.some(({ id }) => id === options.group?.fieldId)) return options;
  return { ...options, group: lanes[0] ? { fieldId: lanes[0].id } : null };
}

const COUNTED: ChartOptions = { kind: "column", value: { summary: "count" } };
/**
 * The options as a chart shows them. Without a choice it has the number of entries as columns, by the first
 * field that could be the columns of a board, else by month. A single number needs no group.
 */
export function withChart(
  options: BaseViewOptions,
  fields: EntryField[],
  presentation: BaseViewPresentation,
): BaseViewOptions {
  if (presentation !== "chart") return options;
  const { chart = COUNTED, group } = options;
  if (group || chart.kind === "number") return { ...options, chart };
  const lanes = fields.find(canBeLanes);
  const dated = fields.find((field) => canGroupBy(field) && hasPeriods(field));
  return {
    ...options,
    chart,
    group: lanes
      ? { fieldId: lanes.id }
      : dated
        ? { fieldId: dated.id, interval: "month" }
        : null,
  };
}

export type ChartGroupBy = {
  fieldId: string;
  interval?: BaseInterval;
  descending?: boolean;
  /** How many of its groups stand on their own. */
  most: number;
};
/** What readBaseChart is asked for by these options, which withChart or a copy of them has filled. */
export function chartQuery({
  chart = COUNTED,
  group,
}: Pick<BaseViewOptions, "chart" | "group">): {
  value: ChartOptions["value"];
  groupBy: ChartGroupBy[];
} {
  const { kind, value, secondGroup } = chart;
  if (!group || kind === "number") return { value, groupBy: [] };
  if (kind === "ring") {
    return { value, groupBy: [{ ...group, most: MAX_CHART_COLORS }] };
  }
  const second = secondGroup && { ...secondGroup, most: MAX_CHART_COLORS };
  return {
    value,
    groupBy: [
      { ...group, most: MAX_CHART_GROUPS },
      ...(second ? [second] : []),
    ],
  };
}

type AnyField = Pick<EntryField, "id" | "type">;
export const imagesOf = <T extends AnyField>(fields: T[]): T[] =>
  fields.filter(({ type }) => type === "file");
export type CardOptions = {
  presentation?: string;
  imageField?: string;
  /** The id of the field. */
  group?: string;
};
/** Whose first image the cards of a gallery show: the chosen field, else the first one with files. */
export function imageFieldOf<T extends AnyField>(
  fields: T[],
  chosen?: string,
): T | undefined {
  const images = imagesOf(fields);
  return images.find(({ id }) => id === chosen) ?? images[0];
}
/** What the cards of this presentation show an image of. */
export function cardImageOf<T extends AnyField>(
  fields: T[],
  { presentation, imageField }: CardOptions,
): T | undefined {
  if (presentation === "gallery") return imageFieldOf(fields, imageField);
  return presentation === "board"
    ? imagesOf(fields).find(({ id }) => id === imageField)
    : undefined;
}

const CARD_FIELDS = 2;
/** What a card has beside the name without a choice. typeOf is what the value is shown as. */
export const usualOnCards = <T extends AnyField>(
  /** Without the name, the image and the group of a board. */
  offered: T[],
  typeOf: (field: T) => string | null | undefined,
): T[] =>
  offered
    .filter((field) => {
      const type = typeOf(field);
      return type && !["file", "long_text", "checkbox"].includes(type);
    })
    .slice(0, CARD_FIELDS);

/** Whether its groups are periods. */
export const hasPeriods = (field: EntryField) => {
  const type = comparedAs(field)?.type;
  return type === "date" || (type !== undefined && isMoment(type));
};
/** What a filter can compare the field by. */
export const comparisonsFor = (field: EntryField) =>
  holdsNoValue(field.type) ? [] : comparisonsOf(comparedAs(field));
/** What the last line can tell of the field. */
export function summariesFor(field: EntryField): BaseSummary[] {
  if (holdsNoValue(field.type)) return [];
  const as = comparedAs(field);
  if (as && (as.list || !isOrdered(as.type))) return ["count"];
  return as?.type === "number" || !as
    ? [...BASE_SUMMARIES]
    : ["count", "min", "max"];
}

/** The accounts that conditions of the filter name, with the field each of them is about. */
export function namedPeople(
  filter: BaseFilter,
  fields: EntryField[],
): { fieldId: string; accountId: string }[] {
  const people = new Set(fields.filter(isPerson).map(({ id }) => id));
  return filterConditions(filter)
    .filter((condition) => people.has(condition.fieldId))
    .flatMap(({ fieldId, values }) =>
      values.flatMap((value) =>
        typeof value === "string" && value !== ME
          ? [{ fieldId, accountId: value.toLowerCase() }]
          : [],
      ),
    );
}

/** The filter to ask for entries with, in which "ich" is the account that reads. */
export function filterFor(
  accountId: string,
  filter: BaseFilter,
  fields: EntryField[],
): BaseFilter {
  const people = new Set(fields.filter(isPerson).map(({ id }) => id));
  const own = (condition: BaseCondition): BaseCondition =>
    people.has(condition.fieldId)
      ? {
          ...condition,
          values: condition.values.map((value) =>
            value === ME ? accountId : value,
          ),
        }
      : condition;
  return {
    match: filter.match,
    conditions: filter.conditions.map((part) =>
      isFilterGroup(part)
        ? { match: part.match, conditions: part.conditions.map(own) }
        : own(part),
    ),
  };
}

/** What the table offers whoever reads the view. */
export type BaseViewSource = {
  /** In their order, the first one names the entry. */
  fields: EntryField[];
  /** By the field that has them, inactive ones too. */
  optionIds: ReadonlyMap<string, ReadonlySet<string>>;
  /** Those of namedPeople that neither see the base nor stand in an entry, as fieldId:accountId. */
  gone: ReadonlySet<string>;
};

/** A part of the options that the table does not offer: ids only. */
export type IgnoredBasePart = {
  key:
    | "filter"
    | "sort"
    | "group"
    | "fields"
    | "widths"
    | "summaries"
    | "imageField"
    | "chartValue"
    | "secondGroup";
  /** Null for the group that a board needs and the view does not have. */
  fieldId: string | null;
  /** Of a condition the single value it lacks, of a group its interval, of a summary what it is. */
  value?: string | number | boolean;
};

type StoredPart = BaseViewOptions["filter"]["conditions"][number];
type StoredCondition = Extract<StoredPart, { fieldId: string }>;

/**
 * The options as they apply to the table as it is now. What it no longer has is left out and named,
 * and a condition without any value left does not hold back anything. "ich" stays "ich". A link to
 * something hidden or unknown stays as well, because telling would give it away. A board without the
 * group it needs has none, and that is named, too. A chart whose value is gone counts the entries.
 */
export function resolveBaseViewOptions(
  stored: BaseViewOptions,
  { fields, optionIds, gone }: BaseViewSource,
  presentation?: BaseViewPresentation,
): { options: BaseViewOptions; ignored: IgnoredBasePart[] } {
  const ignored: IgnoredBasePart[] = [];
  const known = new Map(fields.map((field) => [field.id, field]));
  /** Whether there is the field and it fits, names it if not. */
  const offers = (
    key: IgnoredBasePart["key"],
    fieldId: string,
    fits: (field: EntryField) => boolean = () => true,
    value?: IgnoredBasePart["value"],
  ) => {
    const field = known.get(fieldId);
    if (field && fits(field)) return true;
    ignored.push({ key, fieldId, ...(value !== undefined && { value }) });
    return false;
  };
  const entries = <T>(key: "widths" | "summaries", all: Record<string, T>) =>
    Object.fromEntries(
      Object.entries(all).filter(([id, value]) =>
        key === "summaries"
          ? offers(
              key,
              id,
              (field) => summariesFor(field).includes(value as BaseSummary),
              value as BaseSummary,
            )
          : offers(key, id),
      ),
    );

  const kept = (condition: StoredCondition): StoredCondition[] => {
    const { fieldId, comparison } = condition;
    const takes = (field: EntryField) =>
      comparisonsFor(field).includes(comparison);
    if (!offers("filter", fieldId, takes)) return [];
    const field = known.get(fieldId)!;
    const as = comparedAs(field);
    const takesNull = comparison === "eq" || comparison === "ne";
    const values = condition.values.flatMap((raw) => {
      // What a hidden value is compared with cannot be judged.
      if (!as || (raw === ME && isPerson(field))) return [raw];
      const checked = checkConditionValue(
        as.type,
        comparison,
        raw,
        optionIds.get(as.fieldId) ?? new Set(),
      );
      if (
        checked.ok &&
        (checked.value !== null || takesNull) &&
        !(isPerson(field) && gone.has(`${fieldId}:${checked.value}`))
      ) {
        return [checked.value as typeof raw];
      }
      if (raw !== null) ignored.push({ key: "filter", fieldId, value: raw });
      return [];
    });
    return values.length > 0 ? [{ ...condition, values }] : [];
  };

  const keptGroup = (
    key: "group" | "secondGroup",
    group: z.output<typeof groupSchema> | null | undefined,
    fits: (field: EntryField) => boolean,
  ): z.output<typeof groupSchema> | null =>
    group && offers(key, group.fieldId, fits)
      ? {
          ...group,
          interval:
            group.interval &&
            offers(
              key,
              group.fieldId,
              (field) => !comparedAs(field) || hasPeriods(field),
              group.interval,
            )
              ? group.interval
              : undefined,
        }
      : null;
  const keptChart = ({
    kind,
    value,
    secondGroup: second,
  }: ChartOptions): ChartOptions => {
    const { summary } = value;
    const isKept =
      summary === "count" ||
      offers(
        "chartValue",
        value.fieldId,
        (field) => summariesFor(field).includes(summary),
        summary,
      );
    const secondGroup = keptGroup("secondGroup", second, canGroupBy);
    return {
      kind,
      value: isKept ? value : COUNTED.value,
      ...(secondGroup && { secondGroup }),
    };
  };

  const { filter, sort, group, imageField, cardSize, chart } = stored;
  const isBoard = presentation === "board";
  if (isBoard && !group) ignored.push({ key: "group", fieldId: null });
  const options: BaseViewOptions = {
    filter: {
      match: filter.match,
      conditions: filter.conditions.flatMap((part): StoredPart[] => {
        if (!isFilterGroup(part)) return kept(part);
        const conditions = part.conditions.flatMap(kept);
        return conditions.length > 0 ? [{ match: part.match, conditions }] : [];
      }),
    },
    sort: sort.filter(({ fieldId }) => offers("sort", fieldId, canSortBy)),
    group: keptGroup("group", group, isBoard ? canBeLanes : canGroupBy),
    fields:
      stored.fields?.filter(
        // The name is always there.
        (id) => id !== fields[0]?.id && offers("fields", id),
      ) ?? null,
    widths: entries("widths", stored.widths),
    summaries: entries("summaries", stored.summaries),
    ...(imageField &&
      offers("imageField", imageField, ({ type }) => type === "file") && {
        imageField,
      }),
    ...(cardSize && { cardSize }),
    ...(chart && { chart: keptChart(chart) }),
  };
  return { options, ignored };
}
