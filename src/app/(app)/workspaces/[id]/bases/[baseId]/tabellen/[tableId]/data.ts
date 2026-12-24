import type { SavedViewItem } from "@/app/_ui/saved-view";
import type { Actor } from "@/lib/auth/actor";
import {
  getBaseEntry,
  getBaseField,
  listBaseFieldOptions,
  listBaseFields,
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
import { comparedAs, resultAs } from "@/lib/bases/entry";
import {
  entryField,
  filterFor,
  namedPeople,
  type BaseViewOptions,
} from "@/lib/bases/view-options";
import { hasOptions } from "@/lib/fields/value";
import { withFormat } from "@/lib/formulas/types";
import { firstPages, windowOf } from "./lines";
import type {
  EntriesAnswer,
  EntriesRequest,
  EntryWindow,
  Stand,
  Summaries,
} from "./request";
import type { EntryField, ShownAs } from "./types";
import {
  entriesQuery,
  missingNotes,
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
function resultShownAs({ format, formula }: BaseField): ShownAs | null {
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
  const listed = await listFields(actor, baseId, tableId);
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
      page.items.map(({ options }) => options),
    ));
  return (
    resolved &&
    page.items.map(
      ({ id, name, shared, canChange, version, presentation }, at) => {
        const { options, ignored } = resolved[at]!;
        return {
          id,
          name,
          shared,
          canChange,
          version,
          presentation,
          href:
            path +
            entriesQuery(
              shownDisplay({ options, presentation, view: id }, fields),
            ),
          ignored: missingNotes(ignored, fields),
        };
      },
    )
  );
}

/** Queries of one request at once, so that it does not take the whole connection pool. */
const PARALLEL = 4;

type Place = { actor: Actor; baseId: string; tableId: string };
type Fields = ReturnType<typeof entryField>[];

async function loadWindows(
  { actor, baseId, tableId }: Place,
  { filter, sort, group }: BaseViewOptions,
  fields: Fields,
  windows: EntryWindow[],
): Promise<BaseEntry[][] | null> {
  const loaded: BaseEntry[][] = [];
  for (let start = 0; start < windows.length; start += PARALLEL) {
    const pages = await Promise.all(
      windows.slice(start, start + PARALLEL).map(({ offset, limit, value }) =>
        readBaseEntries(actor, baseId, tableId, {
          filter: filterFor(actor.accountId, filter, fields),
          sort,
          offset,
          limit,
          ...(group && value !== undefined && { group: { ...group, value } }),
        }),
      ),
    );
    for (const page of pages) {
      if (page.status === "not_found") return null;
      // Such as of a group whose option has just gone.
      loaded.push(page.status === "ok" ? page.items : []);
    }
  }
  return loaded;
}

const summarize = (
  { actor, baseId, tableId }: Place,
  { filter, group }: BaseViewOptions,
  fields: Fields,
  fieldIds: string[] = [],
) =>
  summarizeBaseEntries(actor, baseId, tableId, {
    filter: filterFor(actor.accountId, filter, fields),
    ...(group && { groupBy: group }),
    fieldIds,
  });

async function loadStand(
  place: Place,
  options: BaseViewOptions,
  fields: Fields,
): Promise<Stand | null> {
  const found = await summarize(place, options, fields);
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
): Promise<Summaries | null> {
  const fieldIds = Object.keys(options.summaries);
  const found = await summarize(place, options, fields, fieldIds);
  return found.status === "ok"
    ? {
        all: found.summary,
        groups: found.groups.map(({ value, summary }) => ({ value, summary })),
      }
    : null;
}

const PEOPLE = ["person", "created_by", "updated_by"];

/** The accounts that the entries and groups name. */
function namedIn(
  fields: Fields,
  { group }: BaseViewOptions,
  { windows, entry, stand }: Omit<EntriesAnswer, "people">,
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
): Promise<EntriesAnswer | null> {
  const place = { actor, baseId, tableId };
  const listed = await listFields(actor, baseId, tableId);
  const resolved = await resolveBaseOptions(
    actor,
    baseId,
    tableId,
    readAddress(params).options,
  );
  if (!listed || !resolved) return null;
  const { options } = resolved;
  const fields = listed.map(entryField);
  const [windows, stand, summary, entry] = await Promise.all([
    loadWindows(place, options, fields, request.windows),
    request.stand ? loadStand(place, options, fields) : undefined,
    request.summary ? loadSummaries(place, options, fields) : undefined,
    request.entryId
      ? getBaseEntry(actor, baseId, tableId, request.entryId)
      : undefined,
  ]);
  if (!windows || stand === null || summary === null) return null;
  const answer = { windows, stand, summary, entry };
  const named = namedIn(fields, options, answer);
  const people =
    named.length > 0 ? await listBasePeople(actor, baseId, named) : [];
  return { ...answer, people: people.filter(({ id }) => named.includes(id)) };
}

export type FirstEntries = {
  stand: Stand;
  /** Of firstPages, in their order. */
  windows: BaseEntry[][];
  /** Whom the page can name: who sees the base and whom the entries, groups and filter name. */
  people: BasePerson[];
};

/** What the server renders. Null when the actor does not see the table. */
export async function loadFirst(
  actor: Actor,
  baseId: string,
  tableId: string,
  options: BaseViewOptions,
  shown: EntryField[],
): Promise<FirstEntries | null> {
  const place = { actor, baseId, tableId };
  const stand = await loadStand(place, options, shown);
  const windows =
    stand &&
    (await loadWindows(place, options, shown, firstPages(stand).map(windowOf)));
  if (!windows) return null;
  return {
    stand,
    windows,
    people: await listBasePeople(actor, baseId, [
      ...new Set([
        ...namedIn(shown, options, { windows, stand }),
        ...namedPeople(options.filter, shown).map(({ accountId }) => accountId),
        // A new entry names whoever adds it.
        actor.accountId,
      ]),
    ]),
  };
}
