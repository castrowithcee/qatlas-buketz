import type { FilterGroup, FilterValue } from "./filter";
import type { ProjectFieldWithOptions } from "@/lib/fields";
import {
  checkFieldValue,
  type FieldType,
  type FieldValue,
} from "@/lib/fields/value";
import type { ScheduleRule } from "@/lib/tasks/schedule";
import { filterConditions, type BaseFilter } from "@/lib/bases/entry-filter";
import type { BaseInterval, CardSize } from "@/lib/bases/rules";
import type { BaseSummary, ChartOptions } from "@/lib/bases/view-options";
import { COLUMN_WIDTH } from "@/lib/views/rules";
import type { ConditionField } from "./conditions";
import type { IconName } from "./icons";
import { pickedName } from "./picked-people";
import type { AnyPresentation } from "./presentations";

/**
 * How filter, sorting, grouping and columns of a list stand in the address. What there is to choose
 * from and what it means belongs to the view-options.ts beside each page.
 */

export type Choice = {
  id: string;
  name: string;
  /** What a column of a table explains itself with. */
  description?: string;
  icon?: IconName;
};
export type SortBy = { id: string; descending: boolean };

/** Everything as it is written in the address. */
export type DisplayOptions = {
  group: string;
  sort: string;
  descending: boolean;
  /** What the columns of the board stand for. */
  columns: string;
  /** Address parameter to its chosen values. */
  filters: FilterValue;
  /** Columns of the table beside the name, in their order; null for the default. */
  fields: string[] | null;
  /** Set widths of the columns, in CSS pixels at the default text size. */
  widths?: Record<string, number>;
  /** What moving a task in a Gantt chart does to those that wait for it; left out for "none". */
  rule?: ScheduleRule;
  /** Whether Saturday and Sunday count for nothing there; left out for "no". */
  skipWeekends?: boolean;
  /** Without it the address leaves the presentation to the open saved view. */
  presentation?: AnyPresentation;
  /** The open saved view; it travels with the display, which may differ from it. */
  view?: string;
  /** What is sorted by behind `sort`, where the page offers more than one. */
  thenBy?: SortBy[];
  /** In place of `filters`, where the page offers conditions. */
  conditions?: BaseFilter;
  /** Of groups that are periods, a day without one. */
  interval?: BaseInterval;
  groupsDescending?: boolean;
  /** What the last line tells, by column. */
  summaries?: Record<string, BaseSummary>;
  /** One of `images`, left out for the first of them in a gallery and for none on a board. */
  imageField?: string;
  /** Left out for "medium". */
  cardSize?: CardSize;
  /** Left out for the number of entries as columns. Its groups are those of the view. */
  chart?: ChartOptions;
};

/** What a page offers; only what the actor sees. */
export type DisplayChoices = {
  /** The first is the default. */
  presentations: readonly AnyPresentation[];
  /** Whether what a Gantt chart shows can wait for each other, so that moving one needs a rule. */
  hasRule?: boolean;
  filters: FilterGroup[];
  groups: Choice[];
  /** The one a new view begins with, in place of that of the open view. */
  newGroup?: string;
  sorts: Choice[];
  /** What the menu does not name as a chosen sorting. */
  defaultSort: string;
  /** The first column of the table, which is always there. */
  nameColumn: Choice;
  /** What the table can show beside the name. */
  columns: Choice[];
  defaultColumns: string[];
  /** What the columns of the board can stand for. With `conditions` they are its groups. */
  lanes: Choice[];
  /** What conditions can be about; there are no `filters` then. */
  conditions?: ConditionField[];
  /** How many of `sorts` count at once, one by default. */
  maxSorts?: number;
  /** Those of `groups` that are periods. */
  periods?: string[];
  /** What the last line can tell, by column. */
  summaries?: Record<string, BaseSummary[]>;
  /** What the cards of a gallery or a board can take their image from. */
  images?: Choice[];
};

export type DisplayField = Pick<
  ProjectFieldWithOptions,
  "fieldId" | "name" | "description" | "type" | "archived" | "options"
>;

type CatalogLike = {
  id: string;
  name: string;
  active: boolean;
  /** All that it stands for, itself included. */
  ids?: string[];
};

const FIELD_PREFIX = "feld.";
export const NO_GROUP = "keine";
export const NO_VALUE = "ohne";
export const NOBODY = "niemand";
export const ME = "ich";

const VIEW_PARAM = "ansicht";
const PRESENTATION_PARAM = "darstellung";
const PRESENTATION_VALUES: Record<AnyPresentation, string> = {
  list: "liste",
  board: "kanban",
  table: "tabelle",
  calendar: "kalender",
  gantt: "gantt",
  gallery: "galerie",
  chart: "diagramm",
};
const RULE_PARAM = "abhaengige";
const RULE_VALUES: Record<Exclude<ScheduleRule, "none">, string> = {
  overlap: "ueberschneidung",
  gap: "abstand",
};
const WEEKENDS_PARAM = "wochenenden";
const WITHOUT_WEEKENDS = "ohne";
const OPTION_KEYS = [
  "felder",
  "breite",
  "gruppe",
  "spalten",
  "sortierung",
  "richtung",
  RULE_PARAM,
  WEEKENDS_PARAM,
  VIEW_PARAM,
  PRESENTATION_PARAM,
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const GROUPABLE: FieldType[] = ["single_select", "person", "checkbox"];

export const ME_CHOICE = { id: ME, name: "Ich" };
export const NOBODY_CHOICE = { id: NOBODY, name: "Niemand" };
export const YES_NO = [
  { id: "ja", name: "Ja" },
  { id: "nein", name: "Nein" },
];

export const fieldKey = ({ fieldId }: { fieldId: string }) =>
  `${FIELD_PREFIX}${fieldId}`;
export const fieldOf = (fields: DisplayField[], key: string) =>
  fields.find((field) => fieldKey(field) === key);
const fieldName = ({ name, archived }: DisplayField) =>
  archived ? `${name} (archiviert)` : name;
/** A blank text is no value, so it cannot collide with a text that reads "ohne". */
const emptyToken = (type: FieldType) =>
  type === "text" ? "" : type === "person" ? NOBODY : NO_VALUE;

/** Inactive entries stay, marked as such. */
export const namedEntries = (entries: CatalogLike[]): Choice[] =>
  entries.map(({ id, name, active }) => ({
    id,
    name: active ? name : `${name} (deaktiviert)`,
  }));

export const fieldChoices = (fields: DisplayField[]): Choice[] =>
  fields.map((field) => ({
    id: fieldKey(field),
    name: fieldName(field),
    ...(field.description && { description: field.description }),
  }));

export const groupableFields = (fields: DisplayField[]) =>
  fields.filter(({ type }) => GROUPABLE.includes(type));

export function fieldFilterGroup(
  /** Those whose names are known. */
  people: Choice[],
  field: DisplayField,
  /** From whom a field for a person can be filtered. */
  from: NonNullable<FilterGroup["people"]>,
): FilterGroup {
  const empty = { id: emptyToken(field.type), name: "Ohne Wert" };
  const group = { id: fieldKey(field), name: fieldName(field) };
  switch (field.type) {
    case "text":
    case "number":
    case "date":
      return { ...group, input: field.type, options: [empty] };
    case "checkbox":
      return { ...group, options: [...YES_NO, empty] };
    case "single_select":
    case "multi_select":
      return {
        ...group,
        options: [
          ...namedEntries(field.options).map((choice, at) => {
            const { color, icon } = field.options[at]!;
            // `icon` of a choice is one of the interface.
            return { ...choice, color, symbol: icon };
          }),
          empty,
        ],
      };
    case "person":
      return {
        ...group,
        people: from,
        options: [ME_CHOICE, NOBODY_CHOICE, ...people],
      };
  }
}

/** The chosen columns as they are kept: null when they are the default. */
export const chosenColumns = (
  { defaultColumns }: Pick<DisplayChoices, "defaultColumns">,
  ids: string[],
): string[] | null => (ids.join() === defaultColumns.join() ? null : ids);

/** What is sorted by, the first counts most; empty for the usual order. */
export const sortedBy = (
  { defaultSort }: Pick<DisplayChoices, "defaultSort">,
  { sort, descending, thenBy = [] }: DisplayOptions,
): SortBy[] =>
  sort === defaultSort ? [] : [{ id: sort, descending }, ...thenBy];

export const withSorting = <Options extends DisplayOptions>(
  { defaultSort }: Pick<DisplayChoices, "defaultSort">,
  options: Options,
  [first = { id: defaultSort, descending: false }, ...thenBy]: SortBy[],
): Options => ({
  ...options,
  sort: first.id,
  descending: first.descending,
  thenBy,
});

/** How many filters are set. */
export const filterCount = (
  { filters }: Pick<DisplayChoices, "filters">,
  options: DisplayOptions,
) =>
  options.conditions
    ? filterConditions(options.conditions).length
    : activeFilters(options.filters, filters).length;

/** Whether what a column shows is filtered. */
export const isFiltered = (
  { filters, conditions }: DisplayOptions,
  id: string,
) =>
  conditions
    ? filterConditions(conditions).some(({ fieldId }) => fieldId === id)
    : filters[id] !== undefined;

/** The ids of the columns the table shows beside the name. */
export const shownColumns = (
  { defaultColumns }: Pick<DisplayChoices, "defaultColumns">,
  { fields }: Pick<DisplayOptions, "fields">,
): string[] => fields ?? defaultColumns;

/** An empty "felder=" is the name alone; only invalid ids are as good as none. */
function readColumns(
  params: URLSearchParams,
  choices: DisplayChoices,
): string[] | null {
  const raw = params.getAll("felder");
  const known = choices.columns.map(({ id }) => id);
  const ids = [...new Set(raw.filter((id) => known.includes(id)))];
  if (ids.length === 0 && !(raw.length === 1 && raw[0] === "")) return null;
  return chosenColumns(choices, ids);
}

export const clampColumn = (width: number) =>
  Math.round(Math.min(COLUMN_WIDTH.max, Math.max(COLUMN_WIDTH.min, width)));

/** Each as "<column>:<width>". */
function readWidths(
  params: URLSearchParams,
  { columns, nameColumn }: DisplayChoices,
): Record<string, number> | undefined {
  const widths: Record<string, number> = {};
  for (const raw of params.getAll("breite")) {
    const [, id, text] = /^(.+):(\d+)$/.exec(raw) ?? [];
    const width = Number(text);
    if (
      [nameColumn, ...columns].some((column) => column.id === id) &&
      width === clampColumn(width)
    ) {
      widths[id!] = width;
    }
  }
  return Object.keys(widths).length > 0 ? widths : undefined;
}

/** The option that this value means, which can stand for others. */
export const optionOf = ({ options }: FilterGroup, raw: string) =>
  options.find(({ id, ids = [id] }) =>
    [raw, raw.toLowerCase()].some((value) => ids.includes(value)),
  );

/** The value as it is written in the address; null when it cannot be chosen. */
function readValue(group: FilterGroup, raw: string): string | null {
  const known = optionOf(group, raw);
  if (known) return known.id;
  if (!group.input) return null;
  if (group.input === "number" && raw.trim() === "") return null;
  const checked = checkFieldValue(
    group.input,
    group.input === "number" ? Number(raw) : raw,
    { optionIds: new Set(), accountIds: new Set() },
  );
  if (!checked.ok) return null;
  if (checked.value !== null) return String(checked.value);
  const empty = emptyToken(group.input);
  return group.options.some(({ id }) => id === empty) ? empty : null;
}

/** What Next.js hands to a page, as URLSearchParams. */
export function toSearchParams(
  record: Record<string, string | string[] | undefined>,
): URLSearchParams {
  return new URLSearchParams(
    Object.entries(record).flatMap(([key, value]) =>
      [value ?? []].flat().map((entry) => [key, entry]),
    ),
  );
}

/** Reads the address. Whatever is invalid or no longer visible is left out without an error. */
export function readDisplay(
  params: URLSearchParams,
  choices: DisplayChoices,
  defaults: DisplayOptions,
  /** Views that are always there, besides the ids of the saved ones. */
  fixedViews: readonly string[] = [],
): DisplayOptions {
  const chosen = (key: string, offered: Choice[], fallback: string) => {
    const raw = params.get(key);
    return offered.some(({ id }) => id === raw) ? raw! : fallback;
  };
  const filters: FilterValue = {};
  for (const group of choices.filters) {
    const values = params
      .getAll(group.id)
      .map((raw) => readValue(group, raw))
      .filter((value) => value !== null);
    if (values.length > 0) {
      filters[group.id] = group.single ? [values[0]!] : [...new Set(values)];
    }
  }
  const view = params.get(VIEW_PARAM)?.toLowerCase();
  const widths = readWidths(params, choices);
  const rule = (["overlap", "gap"] as const).find(
    (one) => RULE_VALUES[one] === params.get(RULE_PARAM),
  );
  const presentation = choices.presentations.find(
    (one) => PRESENTATION_VALUES[one] === params.get(PRESENTATION_PARAM),
  );
  return {
    ...(presentation && { presentation }),
    ...(view && (UUID.test(view) || fixedViews.includes(view)) && { view }),
    group: chosen("gruppe", choices.groups, defaults.group),
    sort: chosen("sortierung", choices.sorts, defaults.sort),
    descending: params.get("richtung") === "ab",
    columns: chosen("spalten", choices.lanes, defaults.columns),
    filters,
    fields: readColumns(params, choices),
    ...(widths && { widths }),
    ...(choices.presentations.includes("gantt") && {
      ...(rule && choices.hasRule && { rule }),
      ...(params.get(WEEKENDS_PARAM) === WITHOUT_WEEKENDS && {
        skipWeekends: true,
      }),
    }),
  };
}

/**
 * The query of the address for these options, with "?" or empty. Defaults are left out, the order
 * is stable and parameters of others in current stay.
 */
export function displayQuery(
  options: DisplayOptions,
  {
    defaults,
    presentation: usual,
    filterKeys,
  }: {
    defaults: DisplayOptions;
    presentation: AnyPresentation;
    /** Address parameters of the filters, in the order they are written. Fields follow them. */
    filterKeys: string[];
  },
  current: URLSearchParams = new URLSearchParams(),
): string {
  const query = new URLSearchParams(
    [...current].filter(
      ([key]) =>
        !OPTION_KEYS.includes(key) &&
        !filterKeys.includes(key) &&
        !key.startsWith(FIELD_PREFIX),
    ),
  );
  // The usual one goes without saying, but beside a saved view it has to be said.
  const { presentation } = options;
  if (presentation && (presentation !== usual || options.view)) {
    query.append(PRESENTATION_PARAM, PRESENTATION_VALUES[presentation]);
  }
  if (options.group !== defaults.group) query.append("gruppe", options.group);
  if (options.columns !== defaults.columns) {
    query.append("spalten", options.columns);
  }
  if (options.sort !== defaults.sort) query.append("sortierung", options.sort);
  if (options.descending) query.append("richtung", "ab");
  if (options.fields) {
    for (const id of options.fields.length > 0 ? options.fields : [""]) {
      query.append("felder", id);
    }
  }
  for (const [id, width] of Object.entries(options.widths ?? {}).sort()) {
    query.append("breite", `${id}:${width}`);
  }
  const { rule = "none", skipWeekends } = options;
  if (rule !== "none") query.append(RULE_PARAM, RULE_VALUES[rule]);
  if (skipWeekends) query.append(WEEKENDS_PARAM, WITHOUT_WEEKENDS);
  const fields = Object.keys(options.filters)
    .filter((key) => key.startsWith(FIELD_PREFIX))
    .sort();
  for (const key of [...filterKeys, ...fields]) {
    for (const value of [...(options.filters[key] ?? [])].sort()) {
      query.append(key, value);
    }
  }
  if (options.view) query.append(VIEW_PARAM, options.view);
  const text = query.toString();
  return text && `?${text}`;
}

/** Address parameter that names a group once per further page of it. */
export const MORE_PARAM = "mehr";

/** What the address holds to show one more page of the group besides those in more. */
export const oneMore = (more: string[], key: string) =>
  new URLSearchParams([...more, key].map((one) => [MORE_PARAM, one]));

/** How a chosen value reads; typed ones are not among the options of the group. */
export function filterValueName(group: FilterGroup, value: string): string {
  const known = group.options.find(({ id }) => id === value)?.name;
  if (known !== undefined) return known;
  // The page does not know them before it is loaded with the filter.
  if (group.people) return pickedName(value);
  if (group.input === "date") {
    const date = value.split("-").reverse().join(".");
    return group.until ? `bis ${date}` : date;
  }
  return group.input === "number" ? value.replace(".", ",") : value;
}

/** The ids that these filters choose people by, to look them up before the filters are read. */
export function filterPeople(
  groups: FilterGroup[],
  filters: readonly (URLSearchParams | FilterValue)[],
): string[] {
  const keys = groups.flatMap(({ id, people }) => (people ? [id] : []));
  const ids = filters.flatMap((one) =>
    keys.flatMap((key) =>
      one instanceof URLSearchParams ? one.getAll(key) : (one[key] ?? []),
    ),
  );
  return [...new Set(ids)].filter((id) => UUID.test(id));
}

/** The filtered fields in the order of the filters, each with its chosen values in words. */
export function activeFilters(
  filters: FilterValue,
  groups: FilterGroup[],
): { key: string; name: string; values: string }[] {
  return groups.flatMap((group) => {
    const chosen = filters[group.id];
    if (!chosen?.length) return [];
    const values = chosen.map((value) => filterValueName(group, value));
    return [{ key: group.id, name: group.name, values: values.join(", ") }];
  });
}

/** Ids for a filter of the operations: null for the empty one, the account for "ich". */
export const idsOrNull = (values: string[], empty: string, me: string) => [
  ...new Set(values.map((v) => (v === empty ? null : v === ME ? me : v))),
];

function fieldValue(type: FieldType, me: string, value: string): FieldValue {
  if (value === emptyToken(type)) return null;
  if (type === "number") return Number(value);
  if (type === "checkbox") return value === "ja";
  return value === ME ? me : value;
}

/** The filter by custom fields for the operations, undefined without one. */
export function customFieldFilter(
  fields: DisplayField[],
  filters: FilterValue,
  me: string,
): Record<string, FieldValue[]> | undefined {
  const entries = fields.flatMap((field) => {
    const values = filters[fieldKey(field)];
    return values
      ? [[field.fieldId, values.map((v) => fieldValue(field.type, me, v))]]
      : [];
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export type GroupEntry = {
  value: string | boolean | null;
  name: string;
  /** All values that fall into it, where its own is not the only one. */
  values?: (string | boolean | null)[];
  /** Only listed while the group holds something. */
  retired?: boolean;
};

export const catalogGroups = (entries: CatalogLike[]): GroupEntry[] =>
  namedEntries(entries).map(({ id, name }, at) => ({
    value: id,
    name,
    values: entries[at]!.ids,
    retired: !entries[at]!.active,
  }));
export const choiceGroups = (
  choices: Pick<Choice, "id" | "name">[],
): GroupEntry[] => choices.map(({ id, name }) => ({ value: id, name }));
export const groupWithout = (name: string): GroupEntry => ({
  value: null,
  name,
});

export function fieldGroups(
  people: Choice[],
  field: DisplayField,
): GroupEntry[] {
  const values: GroupEntry[] =
    field.type === "checkbox"
      ? [
          { value: true, name: "Ja" },
          { value: false, name: "Nein" },
        ]
      : field.type === "person"
        ? choiceGroups(people)
        : catalogGroups(field.options);
  return [...values, groupWithout("Ohne Wert")];
}

/** The values of the fields for a person of an object. */
export const fieldPeople = (
  fields: DisplayField[],
  values: Record<string, FieldValue> = {},
): FieldValue[] =>
  fields.flatMap(({ type, fieldId }) =>
    type === "person" ? [values[fieldId] ?? null] : [],
  );

/** Whether the groups by this field are people. */
export const isPersonField = (fields: DisplayField[], key: string) =>
  fieldOf(fields, key)?.type === "person";

/** A filter by several values narrowed to one of them; null when it excludes that one. */
export const narrowTo = <T>(accepted: T[] | undefined, one: T) =>
  accepted && !accepted.includes(one) ? null : [one];

/** The same for a group of several values, which it can exclude in part. */
export function narrowToAny<T>(accepted: T[] | undefined, values: T[]) {
  const left = accepted
    ? values.filter((value) => accepted.includes(value))
    : values;
  return left.length > 0 ? left : null;
}

export type DisplayGroup<Filter> = {
  /** Stable within one grouping. */
  key: string;
  name: string;
  /** The value of what is in it, null for what has none. */
  value: GroupEntry["value"];
  /** The complete filter that yields what is in this group. */
  filter: Filter;
  count: number;
};

/** The groups in their order, empty ones included, with their counts. */
export function countedGroups<Filter>(
  entries: GroupEntry[],
  counts: { value: GroupEntry["value"]; count: number }[],
  /** The filter narrowed to one group; null when the filter excludes the whole group. */
  narrowed: (
    value: GroupEntry["value"],
    values: GroupEntry["value"][],
  ) => Filter | null,
): DisplayGroup<Filter>[] {
  const valuesOf = ({ value, values = [value] }: GroupEntry) => values;
  // Such as somebody who left the project and is still named in it.
  const unknown = counts
    .filter(
      ({ value }) => !entries.some((entry) => valuesOf(entry).includes(value)),
    )
    .map(({ value }): GroupEntry => ({ value, name: "Unbekannt" }));
  return [...entries, ...unknown].flatMap((entry) => {
    const { value, name, retired } = entry;
    const values = valuesOf(entry);
    const filter = narrowed(value, values);
    const count = counts
      .filter((c) => values.includes(c.value))
      .reduce((sum, c) => sum + c.count, 0);
    if (!filter || (retired && count === 0)) return [];
    const key = value === null ? NO_VALUE : String(value);
    return [{ key, name, value, filter, count }];
  });
}
