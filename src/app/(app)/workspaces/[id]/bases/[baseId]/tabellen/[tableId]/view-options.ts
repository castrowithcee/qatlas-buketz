import type { ConditionField } from "@/app/_ui/conditions";
import {
  chosenColumns,
  ME,
  NO_GROUP,
  sortedBy,
  withSorting,
  type Choice,
  type DisplayChoices,
  type DisplayOptions,
} from "@/app/_ui/display-options";
import { FIELD_WIDTHS } from "@/app/_ui/field-widths";
import { BASE_FIELD_TYPE_ICONS } from "@/app/_ui/field-type-labels";
import { ignoredNotes } from "@/app/_ui/saved-view";
import type { FixedView } from "@/app/_ui/view-bar";
import type { BasePerson } from "@/lib/bases";
import {
  comparedAs,
  type EntryField as ComparedField,
} from "@/lib/bases/entry";
import { isFilterGroup, type BaseFilter } from "@/lib/bases/entry-filter";
import {
  MAX_CONDITIONS,
  MAX_SORT_FIELDS,
  MAX_SUMMARY_FIELDS,
  type BaseInterval,
  type BaseViewPresentation,
  type CardSize,
  type ChartKind,
} from "@/lib/bases/rules";
import {
  baseFilterSchema,
  baseViewOptionsSchema,
  canBeLanes,
  canGroupBy,
  canSortBy,
  cardImageOf,
  comparisonsFor,
  hasPeriods,
  imagesOf,
  summariesFor,
  usualOnCards,
  withChart,
  withLanes,
  type BaseSummary,
  type BaseViewOptions,
  type CardOptions,
  type ChartOptions,
  type IgnoredBasePart,
} from "@/lib/bases/view-options";
import { holdsNoValue, type BaseFieldType } from "@/lib/fields/value";
import { shownAs, type EntryField } from "./types";

export { cardImageOf, imageFieldOf, withLanes } from "@/lib/bases/view-options";

/**
 * The display options of the entries of a table: the one place where they meet the address. Whatever shows
 * the entries uses it alike, and so does what loads more of them.
 */

/** Of the first fixed view: the order of the table itself. */
export const OWN_ORDER = "reihenfolge";
const ORDER = { defaultSort: OWN_ORDER };

const PRESENTATIONS: Record<BaseViewPresentation, string> = {
  table: "tabelle",
  list: "liste",
  gallery: "galerie",
  board: "kanban",
  chart: "diagramm",
};
/** What the page of a table can show. */
export const PAGE_PRESENTATIONS = [
  "table",
  "list",
  "gallery",
  "board",
  "chart",
] as const satisfies readonly BaseViewPresentation[];
export type PagePresentation = (typeof PAGE_PRESENTATIONS)[number];
/** In which way the page shows a view. */
export const pagePresentation = (stored?: string): PagePresentation =>
  PAGE_PRESENTATIONS.find((one) => one === stored) ?? "table";
/** The options with what this presentation cannot do without. */
export const fitted = (
  options: BaseViewOptions,
  fields: ComparedField[],
  presentation: PagePresentation,
) => withChart(withLanes(options, fields, presentation), fields, presentation);
const INTERVALS: Record<BaseInterval, string> = {
  day: "tag",
  week: "woche",
  month: "monat",
  year: "jahr",
};
const SUMMARIES: Record<BaseSummary, string> = {
  count: "anzahl",
  sum: "summe",
  average: "durchschnitt",
  min: "kleinster",
  max: "groesster",
};
const SIZES: Record<CardSize, string> = {
  small: "klein",
  medium: "mittel",
  large: "gross",
};
const CHARTS: Record<ChartKind, string> = {
  column: "saeulen",
  bar: "balken",
  line: "linie",
  ring: "ring",
  number: "kennzahl",
};
const DOWN = "ab";

const keyOf = <Key extends string>(names: Record<Key, string>, name?: string) =>
  (Object.keys(names) as Key[]).find((key) => names[key] === name);

// Written as ["all", [field, comparison, ...values], ["any", [...], ...]], which stays short.
type Written = [string, ...unknown[]];

const writeFilter = ({ match, conditions }: BaseFilter): Written => [
  match,
  ...conditions.map((part) =>
    isFilterGroup(part)
      ? writeFilter(part)
      : [part.fieldId, part.comparison, ...part.values],
  ),
];

function readPart(written: unknown): unknown {
  if (!Array.isArray(written)) return null;
  const [first, ...rest] = written as unknown[];
  return first === "all" || first === "any"
    ? { match: first, conditions: rest.map(readPart) }
    : { fieldId: first, comparison: rest[0], values: rest.slice(1) };
}

/** Whatever is no condition is left out on its own. */
function readFilter(raw: string | null): BaseFilter {
  let written: unknown;
  try {
    written = JSON.parse(raw ?? "");
  } catch {
    // Handled like nothing.
  }
  const [match, ...parts] = Array.isArray(written) ? written : [];
  const kept = (list: unknown[]) =>
    list.flatMap((part) => {
      const read = baseFilterSchema.safeParse({ conditions: [readPart(part)] });
      return read.success ? read.data.conditions : [];
    });
  const conditions = parts.flatMap((part): BaseFilter["conditions"] => {
    if (Array.isArray(part) && (part[0] === "all" || part[0] === "any")) {
      const within = kept(part.slice(1)).flatMap((one) =>
        isFilterGroup(one) ? [] : [one],
      );
      return within.length > 0 ? [{ match: part[0], conditions: within }] : [];
    }
    return kept([part]);
  });
  const read = baseFilterSchema.safeParse({
    match: match === "any" ? "any" : "all",
    conditions: conditions.slice(0, MAX_CONDITIONS),
  });
  return read.success ? read.data : { match: "all", conditions: [] };
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Only entries that somebody added without an account. */
export const WITHOUT_ACCOUNT_PARAM = "ohne-konto";
const WITHOUT_ACCOUNT = `${WITHOUT_ACCOUNT_PARAM}=1`;
/** Such a query of an address, or with `isOnly` false the same one. */
export const onlyWithoutAccount = (query: string, isOnly: boolean) =>
  isOnly ? `${query}${query ? "&" : "?"}${WITHOUT_ACCOUNT}` : query;

export type AskedView = {
  options: BaseViewOptions;
  /** No option: no view keeps it, because every place that shows one would have to apply it as well. */
  withoutAccount?: true;
  presentation?: PagePresentation;
  /** The id of a saved view. */
  view?: string;
};

/**
 * Reads the address, without knowing the table: resolveBaseOptions leaves out what it does not have.
 * Whatever has no valid form is left out here, without an error.
 */
export function readAddress(params: URLSearchParams): AskedView {
  /** Each as "<field>:<more>:...", once per field. */
  const listed = (key: string) => {
    const seen = new Set<string>();
    return params.getAll(key).flatMap((raw) => {
      const [id = "", ...more] = raw.split(":");
      const fieldId = id.toLowerCase();
      if (!UUID.test(id) || seen.has(fieldId)) return [];
      seen.add(fieldId);
      return [{ fieldId, more }];
    });
  };
  const [group] = listed("gruppe");
  const fields = listed("felder").map(({ fieldId }) => fieldId);
  const summaries = listed("summen").flatMap(({ fieldId, more }) => {
    const summary = keyOf(SUMMARIES, more[0]);
    return summary ? [[fieldId, summary]] : [];
  });
  const widths = listed("breite").flatMap(({ fieldId, more }) => {
    const read = baseViewOptionsSchema.safeParse({
      widths: { [fieldId]: Number(more[0]) },
    });
    return read.success ? [[fieldId, Number(more[0])]] : [];
  });
  const [image] = listed("bild");
  const cardSize = keyOf(SIZES, params.get("karten") ?? undefined);
  const groupOf = ({ fieldId, more }: { fieldId: string; more: string[] }) => {
    const interval = keyOf(INTERVALS, more[0]);
    return {
      fieldId,
      ...(interval && { interval }),
      ...(more.includes(DOWN) && { descending: true }),
    };
  };
  const kind = keyOf(CHARTS, params.get("diagramm") ?? undefined);
  const [value] = listed("wert");
  const [second] = listed("zweite-gruppe");
  const summary = value && keyOf(SUMMARIES, value.more[0]);
  const isSummed = summary === "sum" || summary === "average";
  const chart: ChartOptions = {
    kind: kind ?? "column",
    value: isSummed
      ? { summary, fieldId: value!.fieldId }
      : { summary: "count" },
    ...(second && { secondGroup: groupOf(second) }),
  };
  const read = baseViewOptionsSchema.safeParse({
    filter: readFilter(params.get("filter")),
    sort: listed("sortierung")
      .slice(0, MAX_SORT_FIELDS)
      .map(({ fieldId, more }) => ({
        fieldId,
        descending: more[0] === DOWN,
      })),
    group: group ? groupOf(group) : null,
    // An empty "felder=" is the name alone; only invalid ids are as good as none.
    fields: fields.length > 0 || params.get("felder") === "" ? fields : null,
    widths: Object.fromEntries(widths),
    summaries: Object.fromEntries(summaries.slice(0, MAX_SUMMARY_FIELDS)),
    ...(image && { imageField: image.fieldId }),
    ...(cardSize && { cardSize }),
    ...((kind || isSummed || second) && { chart }),
  });
  const view = params.get("ansicht") ?? "";
  const presentation = PAGE_PRESENTATIONS.find(
    (one) => PRESENTATIONS[one] === params.get("darstellung"),
  );
  return {
    options: read.success ? read.data : baseViewOptionsSchema.parse({}),
    ...(presentation && { presentation }),
    ...(params.get(WITHOUT_ACCOUNT_PARAM) === "1" && { withoutAccount: true }),
    ...(UUID.test(view) && { view: view.toLowerCase() }),
  };
}

/** The options as the bar and its menus take them. */
export function toDisplay({
  options: {
    filter,
    sort,
    group,
    fields,
    widths,
    summaries,
    imageField,
    cardSize,
    chart,
  },
  presentation,
  view,
}: AskedView): DisplayOptions {
  const base: DisplayOptions = {
    group: group?.fieldId ?? NO_GROUP,
    ...(group?.interval && { interval: group.interval }),
    groupsDescending: group?.descending ?? false,
    sort: OWN_ORDER,
    descending: false,
    columns: "",
    filters: {},
    conditions: filter,
    fields,
    ...(Object.keys(widths).length > 0 && { widths }),
    summaries,
    ...(imageField && { imageField }),
    ...(cardSize && { cardSize }),
    ...(chart && { chart }),
    ...(presentation && { presentation }),
    ...(view && { view }),
  };
  return withSorting(
    ORDER,
    base,
    sort.map(({ fieldId, descending }) => ({ id: fieldId, descending })),
  );
}

type Params = [string, string][];

const groupParam = (
  fieldId: string,
  interval: BaseInterval | undefined,
  isDescending: boolean | undefined,
) =>
  [
    fieldId,
    ...(interval && interval !== "day" ? [INTERVALS[interval]] : []),
    ...(isDescending ? [DOWN] : []),
  ].join(":");

/** The parts of the address that decide which entries there are, in which order. */
function dataParams(options: DisplayOptions): Params {
  const { conditions, group, interval, groupsDescending } = options;
  const params: Params = [];
  if (conditions && conditions.conditions.length > 0) {
    params.push(["filter", JSON.stringify(writeFilter(conditions))]);
  }
  for (const { id, descending } of sortedBy(ORDER, options)) {
    params.push(["sortierung", descending ? `${id}:${DOWN}` : id]);
  }
  if (group !== NO_GROUP) {
    params.push(["gruppe", groupParam(group, interval, groupsDescending)]);
  }
  return params;
}

function chartParams({ chart }: DisplayOptions): Params {
  const params: Params = [];
  if (!chart) return params;
  const { kind, value, secondGroup: second } = chart;
  if (kind !== "column") params.push(["diagramm", CHARTS[kind]]);
  if (value.summary !== "count") {
    params.push(["wert", `${value.fieldId}:${SUMMARIES[value.summary]}`]);
  }
  if (second) {
    const { fieldId, interval, descending } = second;
    params.push(["zweite-gruppe", groupParam(fieldId, interval, descending)]);
  }
  return params;
}

const byId = ([a]: [string, unknown], [b]: [string, unknown]) =>
  a < b ? -1 : 1;
const summaryParams = ({ summaries = {} }: DisplayOptions): Params =>
  Object.entries(summaries)
    .sort(byId)
    .map(([id, summary]) => ["summen", `${id}:${SUMMARIES[summary]}`]);

const textOf = (params: Params) => {
  const query = new URLSearchParams(params).toString();
  return query && `?${query}`;
};

/** What the windows of entries are asked for with; other options change nothing about them. */
export const dataQuery = (options: DisplayOptions) =>
  textOf(dataParams(options));
/** The same for the last line. */
export const summaryQuery = (options: DisplayOptions) =>
  textOf([...dataParams(options), ...summaryParams(options)]);

/** What the numbers of a chart and the entries behind its parts are asked for with. */
export const chartDataQuery = (options: DisplayOptions) =>
  textOf([
    ["darstellung", PRESENTATIONS.chart],
    ...dataParams(options),
    ...chartParams(options),
  ]);

/** The query of the address for these options, with "?" or empty. Defaults are left out. */
export function entriesQuery(options: DisplayOptions): string {
  const { fields, widths = {}, view, imageField, cardSize } = options;
  const presentation = options.presentation as BaseViewPresentation | undefined;
  const params: Params = [];
  // The usual one goes without saying, but beside a saved view it has to be said.
  if (presentation && (presentation !== "table" || view)) {
    params.push(["darstellung", PRESENTATIONS[presentation]]);
  }
  params.push(...dataParams(options));
  for (const id of fields?.length === 0 ? [""] : (fields ?? [])) {
    params.push(["felder", id]);
  }
  for (const [id, width] of Object.entries(widths).sort(byId)) {
    params.push(["breite", `${id}:${width}`]);
  }
  params.push(...summaryParams(options));
  if (imageField) params.push(["bild", imageField]);
  if (cardSize && cardSize !== "medium") {
    params.push(["karten", SIZES[cardSize]]);
  }
  params.push(...chartParams(options));
  if (view) params.push(["ansicht", view]);
  return textOf(params);
}

/** "Alle Einträge" is always there and has no record. */
export const fixedViews = (path: string): FixedView[] => [
  { name: "Alle Einträge", href: path, presentation: "table" },
];

const KINDS: Partial<Record<BaseFieldType, ConditionField["kind"]>> = {
  number: "number",
  date: "date",
  created_at: "date",
  updated_at: "date",
  checkbox: "choice",
  single_select: "choice",
  multi_select: "choice",
  person: "choice",
  created_by: "choice",
  updated_by: "choice",
  link: "choice",
  file: "choice",
};
const PEOPLE: readonly BaseFieldType[] = ["person", "created_by", "updated_by"];

/** What a field can be compared by and with. */
function conditionField(
  field: EntryField,
  people: BasePerson[],
  baseId: string,
): ConditionField {
  const as = comparedAs(field);
  const type = as?.type ?? "link";
  const kind = KINDS[type] ?? "text";
  const options =
    type === "checkbox"
      ? [
          { value: true, name: "Ja" },
          { value: false, name: "Nein" },
        ]
      : PEOPLE.includes(type)
        ? [
            { value: ME, name: "Ich" },
            ...people.map(({ id, name }) => ({ value: id, name })),
          ]
        : (shownAs(field)?.options ?? []).map(
            ({ id, name, active, color, icon }) => ({
              value: id,
              name: active ? name : `${name} (deaktiviert)`,
              color,
              icon,
            }),
          );
  // There is no list of what can be linked, files are only there or not, and an address is compared as
  // text alone.
  const isBare = ["link", "file", "url", "email"].includes(type);
  const offered = comparisonsFor(field).filter(
    (one) => !isBare || (one === "contains" && as),
  );
  const first = kind === "text" ? "contains" : "eq";
  return {
    id: field.id,
    name: field.name,
    icon: BASE_FIELD_TYPE_ICONS[field.type],
    kind,
    ...(PEOPLE.includes(type) && {
      people: {
        scope: { kind: "viewers", at: { placeIds: [baseId] } },
        // Entries still name them.
        outside: people.filter(({ member }) => !member),
      },
    }),
    comparisons: [
      ...offered.filter((one) => one === first),
      ...offered.filter((one) => one !== first && one !== "ne"),
      ...offered.filter((one) => one === "ne"),
      "empty",
      "filled",
    ],
    options,
  };
}

/** What can stand beside the name, and what does without a choice. */
function columnFields(
  fields: EntryField[],
  options: CardOptions,
): { offered: EntryField[]; usual: EntryField[] } {
  const others = fields.slice(1);
  const { presentation, group } = options;
  if (presentation !== "gallery" && presentation !== "board") {
    return { offered: others, usual: others };
  }
  const image = cardImageOf(others, options);
  const offered = others.filter(
    (field) =>
      field !== image &&
      // A card is pressed itself.
      !holdsNoValue(field.type) &&
      // The column of a board says it already.
      !(presentation === "board" && field.id === group),
  );
  return {
    offered,
    usual: usualOnCards(offered, (field) => shownAs(field)?.type),
  };
}

/** What filter, sorting and display of the page offer. */
export function entryDisplay(
  fields: EntryField[],
  /** Those whose names are known. */
  people: BasePerson[],
  baseId: string,
  options: CardOptions = {},
): DisplayChoices {
  const choice = ({ id, name, description, type }: EntryField): Choice => ({
    id,
    name,
    ...(description && { description }),
    icon: BASE_FIELD_TYPE_ICONS[type],
  });
  const { offered, usual } = columnFields(fields, options);
  return {
    presentations: PAGE_PRESENTATIONS,
    filters: [],
    conditions: fields.map((field) => conditionField(field, people, baseId)),
    groups: [
      { id: NO_GROUP, name: "Keine", icon: "close" },
      ...fields.filter(canGroupBy).map(choice),
    ],
    periods: fields.filter(hasPeriods).map(({ id }) => id),
    sorts: [
      { id: OWN_ORDER, name: "Eigene Reihenfolge" },
      ...fields.filter(canSortBy).map(choice),
    ],
    maxSorts: MAX_SORT_FIELDS,
    defaultSort: OWN_ORDER,
    nameColumn: choice(fields[0]!),
    columns: offered.map(choice),
    defaultColumns: usual.map(({ id }) => id),
    images: imagesOf(fields).map(choice),
    lanes: fields.filter(canBeLanes).map(choice),
    summaries: Object.fromEntries(
      fields.map((field) => [field.id, summariesFor(field)]),
    ),
  };
}

/** The options as they were resolved, with the columns null when they are the usual ones. */
export function shownDisplay(
  asked: AskedView,
  fields: EntryField[],
): DisplayOptions {
  const display = toDisplay(asked);
  const defaultColumns = columnFields(fields, display).usual.map(
    ({ id }) => id,
  );
  return {
    ...display,
    fields: display.fields && chosenColumns({ defaultColumns }, display.fields),
  };
}

const PARTS: Record<Exclude<IgnoredBasePart["key"], "filter">, string> = {
  sort: "sortierung",
  group: "gruppe",
  fields: "felder",
  widths: "breite",
  summaries: "summen",
  imageField: "bild",
  chartValue: "wert",
  secondGroup: "zweite-gruppe",
};
const partOf = (
  { key, fieldId }: IgnoredBasePart,
  presentation?: PagePresentation,
) =>
  key === "filter"
    ? (fieldId ?? "")
    : key === "group" && presentation === "board"
      ? "spalten"
      : PARTS[key];
/** What a view names that the table no longer has, in words. */
export const missingNotes = (
  ignored: IgnoredBasePart[],
  fields: Pick<EntryField, "id" | "name">[],
  presentation?: PagePresentation,
) =>
  ignoredNotes(
    ignored.map((part) => ({ key: partOf(part, presentation) })),
    fields,
  );

const WIDTHS: Partial<Record<BaseFieldType, number>> = {
  ...FIELD_WIDTHS,
  // A short name stays readable beside the signs for its description, sorting and filter.
  number: 160,
  date: 160,
  checkbox: 160,
  single_select: 160,
  long_text: 288,
  url: 224,
  email: 224,
  created_at: 176,
  updated_at: 176,
  created_by: 176,
  updated_by: 176,
  link: 208,
};
export const NAME_WIDTH = 256;
/** How wide the column of a field is at first, see FrameColumn. */
export const widthOf = (field: EntryField): number => {
  const as = comparedAs(field);
  return as?.list ? 208 : (WIDTHS[as?.type ?? field.type] ?? 176);
};
