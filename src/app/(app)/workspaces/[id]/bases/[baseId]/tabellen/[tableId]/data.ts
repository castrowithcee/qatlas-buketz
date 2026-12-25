import type { SavedViewItem } from "@/app/_ui/saved-view";
import type { Actor } from "@/lib/auth/actor";
import {
  findBaseEntryOffset,
  findTrashedBaseEntry,
  getBase,
  getBaseEntry,
  getBaseField,
  listBaseFieldOptions,
  listBaseFields,
  listLackingBaseFields,
  listBasePeople,
  listBaseViews,
  readBaseEntries,
  resolveAllBaseOptions,
  resolveBaseOptions,
  summarizeBaseEntries,
  type BaseEntry,
  type BaseField,
  type BasePerson,
} from "@/lib/bases";
import { comparedAs, isMoment, resultAs } from "@/lib/bases/entry";
import { filterConditions } from "@/lib/bases/entry-filter";
import { startReading, type FormulaReading } from "@/lib/bases/formula-live";
import { periodOf } from "@/lib/bases/periods";
import {
  entryField,
  filterFor,
  namedPeople,
  type BaseViewOptions,
} from "@/lib/bases/view-options";
import { hasOptions, type BaseFieldType } from "@/lib/fields/value";
import { withFormat } from "@/lib/formulas/types";
import { toLocalTime } from "@/lib/tasks/local-time";
import { firstPages, windowOf } from "./lines";
import type {
  EntriesAnswer,
  EntriesRequest,
  EntryWindow,
  GroupValue,
  Stand,
  Summaries,
} from "./request";
import type { EntryField, ShownAs } from "./types";
import {
  entriesQuery,
  missingNotes,
  pagePresentation,
  readAddress,
  shownDisplay,
  withLanes,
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
        const options = withLanes(held, fields, shown.presentation);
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
};
/** The formulas that the answer needs for all entries take too long. */
type TooSlow = "too_slow";

/** For all queries of one answer together. */
const readingFor = (
  { filter, sort, group }: BaseViewOptions,
  summaries: BaseViewOptions["summaries"] = {},
) =>
  startReading([
    ...[...filterConditions(filter), ...sort, ...(group ? [group] : [])].map(
      ({ fieldId }) => fieldId,
    ),
    ...Object.keys(summaries),
  ]);

type Fields = ReturnType<typeof entryField>[];

async function loadWindows(
  { actor, baseId, tableId, reading }: Place,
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
          ...(group && value !== undefined && { group: { ...group, value } }),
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
  { actor, baseId, tableId, reading }: Place,
  { filter, group }: BaseViewOptions,
  fields: Fields,
  fieldIds: string[] = [],
) =>
  summarizeBaseEntries(actor, baseId, tableId, {
    filter: filterFor(actor.accountId, filter, fields),
    ...(group && { groupBy: group }),
    fieldIds,
    reading,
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
  { actor, baseId, tableId, reading }: Place,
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
      ...(group && value !== undefined && { group: { ...group, value } }),
    });
    if (found.status === "too_slow") return found.status;
    if (found.status === "ok" && found.offset !== null) {
      return { offset: found.offset, value };
    }
  }
  return null;
}

const PEOPLE = ["person", "created_by", "updated_by"];

/** The accounts that the entries and groups name. */
function namedIn(
  fields: Fields,
  { group }: BaseViewOptions,
  { windows, entry, stand }: Pick<EntriesAnswer, "windows" | "entry" | "stand">,
): string[] {
  const naming = fields.filter((field) =>
    PEOPLE.includes(comparedAs(field)?.type ?? ""),
  );
  const named = [...windows.flat(), ...(entry ? [entry] : [])].flatMap(
    ({ values }) =>
      naming.flatMap(({ id }) => (values[id] ?? []) as string | string[]),
  );
  const groups = naming.some(({ id }) => id === group?.fieldId)
    ? (stand?.groups ?? []).flatMap(({ value }) =>
        typeof value === "string" ? [value] : [],
      )
    : [];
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
  const resolved = await resolveBaseOptions(
    actor,
    baseId,
    tableId,
    readAddress(params).options,
  );
  if (!listed || !resolved) return null;
  const { options } = resolved;
  const reading = readingFor(options, request.summary ? options.summaries : {});
  const place = { actor, baseId, tableId, reading };
  const fields = listed.map(entryField);
  const { entryId } = request;
  const readEntry = () =>
    entryId
      ? getBaseEntry(actor, baseId, tableId, entryId, reading)
      : undefined;
  const [windows, stand, summary, found, offset] = await Promise.all([
    loadWindows(place, options, fields, request.windows),
    request.stand ? loadStand(place, options, fields) : undefined,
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
  const answer = { windows, stand, summary, entry, trash, offset };
  const named = namedIn(fields, options, answer);
  const people =
    named.length > 0 ? await listBasePeople(actor, baseId, named) : [];
  return { ...answer, people: people.filter(({ id }) => named.includes(id)) };
}

export type FirstEntries = {
  stand: Stand;
  /** Of firstPages, in their order. */
  windows: BaseEntry[][];
  /** As in firstPages. */
  byLane?: boolean;
  /** Whom the page can name: who sees the base and whom the entries, groups and filter name. */
  people: BasePerson[];
  /** The one that the address names. Null when the table has none, whatever the reason. */
  entry?: BaseEntry | null;
};

/** What the server renders. Null when the actor does not see the table. */
export async function loadFirst(
  actor: Actor,
  baseId: string,
  tableId: string,
  options: BaseViewOptions,
  shown: EntryField[],
  entryId: string | null = null,
  byLane = false,
): Promise<FirstEntries | null | TooSlow> {
  const place = { actor, baseId, tableId, reading: readingFor(options) };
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
  return {
    stand,
    windows,
    byLane,
    entry,
    people: await listBasePeople(actor, baseId, [
      ...new Set([
        ...namedIn(shown, options, { windows, stand, entry }),
        ...namedPeople(options.filter, shown).map(({ accountId }) => accountId),
        // A new entry names whoever adds it.
        actor.accountId,
      ]),
    ]),
  };
}
