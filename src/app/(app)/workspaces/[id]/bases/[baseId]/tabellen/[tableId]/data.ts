import type { SavedViewItem } from "@/app/_ui/saved-view";
import type { Actor } from "@/lib/auth/actor";
import {
  chartGroup,
  findBaseEntryOffset,
  findTrashedBaseEntry,
  getBase,
  getBaseEntry,
  getBaseField,
  listBaseFieldOptions,
  listBaseFields,
  listLackingBaseFields,
  listBaseViews,
  nameBasePeople,
  readBaseChart,
  readBaseEntries,
  resolveAllBaseOptions,
  resolveBaseOptions,
  summarizeBaseEntries,
  type BaseChart,
  type BaseChartPart,
  type BaseEntry,
  type BaseField,
  type BaseGroupValue,
  type BasePerson,
} from "@/lib/bases";
import { comparedAs, isMoment, resultAs } from "@/lib/bases/entry";
import { filterConditions } from "@/lib/bases/entry-filter";
import { startReading, type FormulaReading } from "@/lib/bases/formula-live";
import { periodOf } from "@/lib/bases/periods";
import {
  chartQuery,
  entryField,
  filterFor,
  namedPeople,
  type BaseViewOptions,
} from "@/lib/bases/view-options";
import { hasOptions, type BaseFieldType } from "@/lib/fields/value";
import { withFormat } from "@/lib/formulas/types";
import { toLocalTime } from "@/lib/tasks/local-time";
import { firstPages, windowOf } from "./lines";
import {
  groupKey,
  readValue,
  REST,
  type AskedPart,
  type EntriesAnswer,
  type EntriesRequest,
  type EntryWindow,
  type GroupValue,
  type Stand,
  type Summaries,
} from "./request";
import type { EntryField, ShownAs } from "./types";
import {
  entriesQuery,
  fitted,
  missingNotes,
  pagePresentation,
  readAddress,
  shownDisplay,
} from "./view-options";

async function readAs(
  actor: Actor,
  baseId: string,
  { tableId, id, type, format }: BaseField,
): Promise<ShownAs> {
  const options = hasOptions(type)
    ? await listBaseFieldOptions(actor, baseId, tableId, id, {
        limit: 500,
        after: null,
      })
    : null;
  return { type, format, options: options?.items ?? [] };
}

/** The values of a formula read like those of a field with their type. Null when that is hidden. */
export function resultShownAs({ format, formula }: BaseField): ShownAs | null {
  const result = withFormat(formula?.result ?? null, format);
  if (!result) return null;
  const item = result.kind === "list" ? result.of : result;
  return {
    type: resultAs(item).type,
    format: item.kind === "number" ? item.format : null,
    options: [],
  };
}

/** What a lookup shows is told by the field it reads, in whatever base that is. */
async function lookupAs(
  actor: Actor,
  { lookup }: BaseField,
): Promise<ShownAs | null> {
  if (!lookup?.aggregation) return null;
  const { aggregation, target } = lookup;
  if (aggregation === "count") {
    return { type: "number", format: null, options: [] };
  }
  const read =
    target &&
    (await getBaseField(actor, target.baseId, target.tableId, target.fieldId));
  if (read?.type === "formula") return resultShownAs(read);
  return read && readAs(actor, target.baseId, read);
}

const listFields = async (actor: Actor, baseId: string, tableId: string) =>
  (await listBaseFields(actor, baseId, tableId, { limit: 500, after: null }))
    ?.items;

/** The fields of a table in their order, the first one names the entry. */
export async function loadFields(
  actor: Actor,
  baseId: string,
  tableId: string,
): Promise<EntryField[] | null> {
  const [listed, lacking] = await Promise.all([
    listFields(actor, baseId, tableId),
    listLackingBaseFields(actor, baseId, tableId),
  ]);
  return listed
    ? Promise.all(
        listed.map(async (field) => ({
          ...(await readAs(actor, baseId, field)),
          id: field.id,
          name: field.name,
          description: field.description,
          required: field.required,
          defaultValue: field.defaultValue,
          reads:
            field.type === "formula"
              ? resultShownAs(field)
              : await lookupAs(actor, field),
          lookup: entryField(field).lookup,
          result: entryField(field).result,
          lacks: lacking.has(field.id),
          isKept: field.formula?.kept,
          label: field.label,
          usable: field.usable,
          conversion: field.conversion,
        })),
      )
    : null;
}

/** The saved views as the bar shows them, with what the table no longer has. */
export async function loadViews(
  actor: Actor,
  baseId: string,
  tableId: string,
  fields: EntryField[],
  path: string,
): Promise<SavedViewItem[] | null> {
  const page = await listBaseViews(actor, baseId, tableId, {
    limit: 500,
    after: null,
  });
  const resolved =
    page &&
    (await resolveAllBaseOptions(
      actor,
      baseId,
      tableId,
      page.items.map(({ options, presentation }) => ({
        options,
        presentation: pagePresentation(presentation),
      })),
    ));
  return (
    resolved &&
    page.items.map(
      ({ id, name, shared, canChange, version, presentation }, at) => {
        const { options: held, ignored } = resolved[at]!;
        const shown = { presentation: pagePresentation(presentation) };
        const options = fitted(held, fields, shown.presentation);
        return {
          id,
          name,
          shared,
          canChange,
          version,
          ...shown,
          href:
            path +
            entriesQuery(shownDisplay({ options, ...shown, view: id }, fields)),
          ignored: missingNotes(ignored, fields, shown.presentation),
        };
      },
    )
  );
}

/** Queries of one request at once, so that it does not take the whole connection pool. */
const PARALLEL = 4;

type Place = {
  actor: Actor;
  baseId: string;
  tableId: string;
  reading: FormulaReading;
  /** The entries behind a part of a chart, in place of a group of the view. */
  within?: BaseGroupValue[];
  /** See AskedView. */
  withoutAccount?: boolean;
};
/** The formulas that the answer needs for all entries take too long. */
type TooSlow = "too_slow";

/** For all queries of one answer together. */
const readingFor = (
  { filter, sort, group }: BaseViewOptions,
  summaries: BaseViewOptions["summaries"] = {},
  chart?: BaseViewOptions["chart"],
) =>
  startReading([
    ...(chart && chart.value.summary !== "count" ? [chart.value.fieldId] : []),
    ...(chart?.secondGroup ? [chart.secondGroup.fieldId] : []),
    ...[...filterConditions(filter), ...sort, ...(group ? [group] : [])].map(
      ({ fieldId }) => fieldId,
    ),
    ...Object.keys(summaries),
  ]);

type Fields = ReturnType<typeof entryField>[];

async function loadWindows(
  { actor, baseId, tableId, reading, within, withoutAccount }: Place,
  { filter, sort, group }: BaseViewOptions,
  fields: Fields,
  windows: EntryWindow[],
): Promise<BaseEntry[][] | null | TooSlow> {
  const loaded: BaseEntry[][] = [];
  for (let start = 0; start < windows.length; start += PARALLEL) {
    const pages = await Promise.all(
      windows.slice(start, start + PARALLEL).map(({ offset, limit, value }) =>
        readBaseEntries(actor, baseId, tableId, {
          filter: filterFor(actor.accountId, filter, fields),
          sort,
          offset,
          limit,
          reading,
          withoutAccount,
          ...(group && value !== undefined && { group: { ...group, value } }),
          ...(within && { group: within }),
        }),
      ),
    );
    for (const page of pages) {
      if (page.status === "not_found") return null;
      if (page.status === "too_slow") return page.status;
      // Such as of a group whose option has just gone.
      loaded.push(page.status === "ok" ? page.items : []);
    }
  }
  return loaded;
}

const summarize = (
  { actor, baseId, tableId, reading, withoutAccount }: Place,
  { filter, group }: BaseViewOptions,
  fields: Fields,
  fieldIds: string[] = [],
) =>
  summarizeBaseEntries(actor, baseId, tableId, {
    filter: filterFor(actor.accountId, filter, fields),
    ...(group && { groupBy: group }),
    fieldIds,
    reading,
    withoutAccount,
  });

async function loadStand(
  place: Place,
  options: BaseViewOptions,
  fields: Fields,
): Promise<Stand | null | TooSlow> {
  const found = await summarize(place, options, fields);
  if (found.status === "too_slow") return found.status;
  if (found.status !== "ok") return null;
  const { count, groups, moreGroups, hidden = 0, pendingEntries } = found;
  return {
    count,
    groups:
      options.group &&
      groups.map(({ value, name, count }) => ({ value, name, count })),
    moreGroups,
    ...(hidden > 0 && { hidden: true }),
    ...(pendingEntries && { pendingEntries }),
  };
}

async function loadSummaries(
  place: Place,
  options: BaseViewOptions,
  fields: Fields,
): Promise<Summaries | null | TooSlow> {
  const fieldIds = Object.keys(options.summaries);
  const found = await summarize(place, options, fields, fieldIds);
  if (found.status === "too_slow") return found.status;
  return found.status === "ok"
    ? {
        all: found.summary,
        groups: found.groups.map(({ value, summary }) => ({ value, summary })),
      }
    : null;
}

async function loadChart(
  { actor, baseId, tableId, reading, withoutAccount }: Place,
  options: BaseViewOptions,
  fields: Fields,
): Promise<{ chart: BaseChart; stand: Stand } | null | TooSlow> {
  const found = await readBaseChart(actor, baseId, tableId, {
    ...chartQuery(options),
    filter: filterFor(actor.accountId, options.filter, fields),
    reading,
    withoutAccount,
  });
  if (found.status === "too_slow") return found.status;
  if (found.status !== "ok") return null;
  const { count, amount, groups, secondGroups, hidden, pendingEntries } = found;
  return {
    chart: { count, amount, groups, secondGroups, hidden },
    stand: {
      count,
      groups: null,
      moreGroups: false,
      ...(pendingEntries && { pendingEntries }),
    },
  };
}

/** What the entries behind a part have in common. The rest is what the chart now does not show on its own. */
function groupsBehind(
  options: BaseViewOptions,
  { group, second }: AskedPart,
  chart: BaseChart | undefined,
): BaseGroupValue[] {
  const [first, by] = chartQuery(options).groupBy;
  return (
    [
      [first, group, chart?.groups],
      [by, second, chart?.secondGroups],
    ] as const
  ).flatMap(([by, key, parts = []]) => {
    if (!by || key === undefined) return [];
    const { value } = readValue(key) ?? { value: null };
    return [
      chartGroup<Pick<BaseChartPart, "value" | "combined">>(by, parts, {
        value,
        combined: key === REST ? 1 : 0,
      }),
    ];
  });
}

/** How many of them there are. */
function countBehind(
  { count, groups, secondGroups }: BaseChart,
  { group, second }: AskedPart,
): number {
  const at = secondGroups.findIndex((part) => groupKey(part) === second);
  if (group === undefined) {
    return second === undefined ? count : (secondGroups[at]?.count ?? 0);
  }
  const found = groups.find((part) => groupKey(part) === group);
  const part = second === undefined ? found : found?.split?.[at];
  return part?.count ?? 0;
}

/** With several values an entry stands in several groups. The first of them will do. */
const TRIED_GROUPS = 3;

/** The groups that an entry stands in, by what summarizeBaseEntries calls them. */
function groupsOf(
  { values }: BaseEntry,
  { fieldId, interval = "day" }: NonNullable<BaseViewOptions["group"]>,
  type: BaseFieldType | undefined,
  timeZone: string,
): GroupValue[] {
  const groupOf = (value: string | number | boolean) => {
    if (typeof value !== "string" || !type) return value;
    if (type === "date") return periodOf(value, interval);
    return isMoment(type)
      ? periodOf(toLocalTime(value, timeZone).date, interval)
      : value;
  };
  const held = [values[fieldId] ?? []].flat();
  return held.length === 0 ? [null] : held.slice(0, TRIED_GROUPS).map(groupOf);
}

async function loadOffset(
  { actor, baseId, tableId, reading, within, withoutAccount }: Place,
  { filter, sort, group }: BaseViewOptions,
  fields: Fields,
  entryId: string,
): Promise<EntriesAnswer["offset"] | TooSlow> {
  let groups: (GroupValue | undefined)[] = [undefined];
  if (group) {
    const [entry, base] = await Promise.all([
      getBaseEntry(actor, baseId, tableId, entryId, reading),
      getBase(actor, baseId),
    ]);
    if (!entry || !base) return null;
    const field = fields.find(({ id }) => id === group.fieldId);
    const type = field && comparedAs(field)?.type;
    groups = groupsOf(entry, group, type, base.timeZone);
  }
  for (const value of groups) {
    const found = await findBaseEntryOffset(actor, baseId, tableId, entryId, {
      filter: filterFor(actor.accountId, filter, fields),
      sort,
      reading,
      withoutAccount,
      ...(group && value !== undefined && { group: { ...group, value } }),
      ...(within && { group: within }),
    });
    if (found.status === "too_slow") return found.status;
    if (found.status === "ok" && found.offset !== null) {
      return { offset: found.offset, value };
    }
  }
  return null;
}

const PEOPLE = ["person", "created_by", "updated_by"];

/** Whom the fields of a new entry start with. */
export const defaultPeople = (
  fields: Pick<EntryField, "type" | "defaultValue">[],
): string[] =>
  fields.flatMap(({ type, defaultValue }) =>
    type === "person" && typeof defaultValue === "string" ? defaultValue : [],
  );

/** The accounts that the entries and groups name. */
function namedIn(
  fields: Fields,
  { group, chart: drawn }: BaseViewOptions,
  {
    windows,
    entry,
    stand,
    chart,
  }: Pick<EntriesAnswer, "windows" | "entry" | "stand" | "chart">,
): string[] {
  const naming = fields.filter((field) =>
    PEOPLE.includes(comparedAs(field)?.type ?? ""),
  );
  const named = [...windows.flat(), ...(entry ? [entry] : [])].flatMap(
    ({ values }) =>
      naming.flatMap(({ id }) => (values[id] ?? []) as string | string[]),
  );
  const groups = [
    { by: group, parts: stand?.groups },
    { by: group, parts: chart?.groups },
    { by: drawn?.secondGroup, parts: chart?.secondGroups },
  ].flatMap(({ by, parts }) =>
    parts && naming.some(({ id }) => id === by?.fieldId)
      ? parts.flatMap(({ value }) => (typeof value === "string" ? value : []))
      : [],
  );
  return [...new Set([...named, ...groups])];
}

/**
 * What an open page asks for, with the filter, the order and the groups that the address names. Null
 * when the actor does not see the table.
 */
export async function answerRequest(
  actor: Actor,
  baseId: string,
  tableId: string,
  params: URLSearchParams,
  request: EntriesRequest,
): Promise<EntriesAnswer | null | TooSlow> {
  const listed = await listFields(actor, baseId, tableId);
  const asked = readAddress(params);
  const resolved = await resolveBaseOptions(
    actor,
    baseId,
    tableId,
    asked.options,
  );
  if (!listed || !resolved) return null;
  const fields = listed.map(entryField);
  const isChart = asked.presentation === "chart";
  const drawn = isChart
    ? fitted(resolved.options, fields, "chart")
    : resolved.options;
  // The groups of a chart are its parts, behind which the entries have none.
  const options = isChart ? { ...drawn, group: null } : drawn;
  const reading = readingFor(
    drawn,
    request.summary ? options.summaries : {},
    isChart ? drawn.chart : undefined,
  );
  const { withoutAccount } = asked;
  const place: Place = { actor, baseId, tableId, reading, withoutAccount };
  const { entryId } = request;
  const part = (isChart && request.part) || {};
  const needsChart =
    request.chart ||
    request.stand ||
    Object.values(part).some((key) => key === REST);
  const charted =
    isChart && needsChart ? await loadChart(place, drawn, fields) : undefined;
  if (charted === null || charted === "too_slow") return charted;
  if (Object.keys(part).length > 0) {
    place.within = groupsBehind(drawn, part, charted?.chart);
  }
  const readEntry = () =>
    entryId
      ? getBaseEntry(actor, baseId, tableId, entryId, reading)
      : undefined;
  const [windows, stand, summary, found, offset] = await Promise.all([
    loadWindows(place, options, fields, request.windows),
    request.stand
      ? charted
        ? { ...charted.stand, count: countBehind(charted.chart, part) }
        : loadStand(place, options, fields)
      : undefined,
    request.summary ? loadSummaries(place, options, fields) : undefined,
    readEntry(),
    entryId && request.offset
      ? loadOffset(place, options, fields, entryId)
      : undefined,
  ]);
  if (
    windows === "too_slow" ||
    stand === "too_slow" ||
    summary === "too_slow" ||
    offset === "too_slow"
  ) {
    return "too_slow";
  }
  if (!windows || stand === null || summary === null) return null;
  const trash =
    entryId && found === null
      ? await findTrashedBaseEntry(actor, baseId, tableId, entryId)
      : undefined;
  // Restored between the two it is in neither. As a lost one it would end what is being written on it.
  const entry = trash === null ? await readEntry() : found;
  const answer = {
    windows,
    stand,
    summary,
    entry,
    trash,
    offset,
    ...(request.chart && { chart: charted?.chart }),
  };
  const named = namedIn(fields, drawn, answer);
  return { ...answer, people: await nameBasePeople(actor, baseId, named) };
}

export type FirstEntries = {
  stand: Stand;
  /** Of firstPages, in their order. */
  windows: BaseEntry[][];
  /** As in firstPages. */
  byLane?: boolean;
  /** Whom the entries, groups, filter and defaults name. All others are searched. */
  people: BasePerson[];
  /** The one that the address names. Null when the table has none, whatever the reason. */
  entry?: BaseEntry | null;
  /** In place of the windows, where the view is one. */
  chart?: BaseChart;
};

/** Whom a page has to name that begins with these entries. */
const peopleFor = (
  actor: Actor,
  baseId: string,
  options: BaseViewOptions,
  shown: EntryField[],
  first: Omit<FirstEntries, "people">,
) =>
  nameBasePeople(
    actor,
    baseId,
    [
      ...namedIn(shown, options, first),
      // resolveBaseOptions left out everybody who neither sees the base nor stands in an entry.
      ...namedPeople(options.filter, shown).map(({ accountId }) => accountId),
    ],
    [
      // A new entry names whoever adds it, and gets its defaults.
      actor.accountId,
      ...defaultPeople(shown),
    ],
  );

/** What the server renders. Null when the actor does not see the table. */
export async function loadFirst(
  actor: Actor,
  baseId: string,
  tableId: string,
  options: BaseViewOptions,
  shown: EntryField[],
  entryId: string | null = null,
  byLane = false,
  withoutAccount = false,
): Promise<FirstEntries | null | TooSlow> {
  const reading = readingFor(options);
  const place = { actor, baseId, tableId, reading, withoutAccount };
  const [stand, entry] = await Promise.all([
    loadStand(place, options, shown),
    entryId === null
      ? undefined
      : getBaseEntry(actor, baseId, tableId, entryId),
  ]);
  if (!stand || stand === "too_slow") return stand;
  const windows = await loadWindows(
    place,
    options,
    shown,
    firstPages(stand, byLane).map(windowOf),
  );
  if (!windows || windows === "too_slow") return windows;
  const first = { stand, windows, byLane, entry };
  return {
    ...first,
    people: await peopleFor(actor, baseId, options, shown, first),
  };
}

/** The same of a chart, which needs none of its entries. The options are fitted to one. */
export async function loadFirstChart(
  actor: Actor,
  baseId: string,
  tableId: string,
  options: BaseViewOptions,
  shown: EntryField[],
  entryId: string | null = null,
  withoutAccount = false,
): Promise<FirstEntries | null | TooSlow> {
  const reading = readingFor(options, {}, options.chart);
  const place = { actor, baseId, tableId, reading, withoutAccount };
  const [charted, entry] = await Promise.all([
    loadChart(place, options, shown),
    entryId === null
      ? undefined
      : getBaseEntry(actor, baseId, tableId, entryId),
  ]);
  if (!charted || charted === "too_slow") return charted;
  const first = { ...charted, windows: [], entry };
  return {
    ...first,
    people: await peopleFor(actor, baseId, options, shown, first),
  };
}
