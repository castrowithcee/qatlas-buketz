import type { PoolClient } from "pg";
import {
  invalidQuery,
  namedInvalid,
  type BaseFilter,
  type InvalidQuery,
} from "@/lib/bases/entry-filter";
import type { BaseSort } from "@/lib/bases/entry-query";
import {
  finite,
  toChartParts,
  type ChartParts,
  type DrawnParts,
} from "@/lib/bases/entry-chart";
import { UUID } from "@/lib/bases/shared";
import { isBlockId } from "@/lib/pages/format/ids";
import { stateOf } from "./entry-state";
import { addFormulas } from "./formulas";
import {
  readApp,
  WITHOUT_ACCOUNT,
  withReader,
  type AppEyes,
  type AppReader,
} from "./reader";

/**
 * The entries that an app shows to whoever uses it. The database finds them by the published app alone, see
 * app.app_entries: which of them, which of their fields and in which order. What is asked for here only narrows that
 * down, and only by fields that are shown. Nothing here adds to its answers. With a personId they are those that this
 * person gets, for whoever may see the app that way, see seen-as.ts, and WITHOUT_ACCOUNT gets what a public app shows
 * to everybody.
 */

/** Null without a block: the entries of a page of kind list, else those of the view in the block. */
export type AppPlace = {
  appId: string;
  pageId: string;
  blockId: string | null;
};

export type AppOption = {
  id: string;
  name: string;
  color: string;
  /** Missing without one. */
  icon?: string;
};
export type AppPerson = { id: string; name: string };
/** In the version that everybody sees. Its content comes from getAppFile. */
export type AppFile = {
  id: string;
  name: string;
  /** Determined from the content. */
  contentType: string;
  /** In bytes. */
  size: number;
};
/** A time is ISO 8601 in UTC. A link has the names of what it leads to. */
export type AppValue =
  string | number | boolean | AppOption | AppPerson | AppFile;
export type AppEntry = {
  id: string;
  /** Null when it is empty. */
  name: string | null;
  /** By field id those that are shown, without the empty ones and those that the actor may not see. */
  values: Record<string, AppValue | AppValue[]>;
  /** What a change is based on. Only for those who may change something of it here. */
  state?: string;
};

/** For the server alone: it tells of the order of the table, so whoever hands it out has to seal it. */
export type AppEntryCursor = object;

export type AppEntriesQuery = {
  /** Holds back more than app, view and block do. "ich" is the actor. */
  filter?: BaseFilter;
  /** In place of the order of the view, with "name" for the name. */
  sort?: BaseSort[];
  /** A text that one of the shown texts holds. */
  q?: string;
};

type Refused = {
  refused:
    | { part: "cursor" }
    | {
        part: "filter" | "sort";
        field: string;
        reason: "unknown" | "unfit";
      };
};

function toInvalid({ refused }: Refused): InvalidQuery {
  if (refused.part === "cursor") {
    return invalidQuery("cursor", "The cursor is not valid.");
  }
  // The same for one that is not shown and one that never was.
  return namedInvalid(
    refused.part,
    refused.field,
    refused.reason === "unknown"
      ? "Not a field that is shown here."
      : refused.part === "sort"
        ? "The entries cannot be sorted by this field."
        : "The comparison does not fit the field.",
  );
}

/** Without an account nobody is told what is wrong. */
const refuse = (reader: AppReader, found: Refused) =>
  reader === WITHOUT_ACCOUNT
    ? { status: "not_found" as const }
    : toInvalid(found);

/** Null for a number beyond what JSON.parse can hold. */
const told = <T>(value: T): T | null =>
  value === Infinity || value === -Infinity ? null : value;

/** live: the ids of shown formulas whose values are still to be added. editable: those that the actor can change. */
type Found = {
  entries: AppEntry[];
  next: AppEntryCursor | null;
  live: string[] | null;
  editable?: string[] | null;
};

/** Whether there can be such a place at all, before the database is asked. */
export const isAppPlace = ({ appId, pageId, blockId }: AppPlace) =>
  UUID.test(appId) &&
  isBlockId(pageId) &&
  (blockId === null || isBlockId(blockId));

async function select<T>(
  client: PoolClient,
  read: "app.app_entries" | "app.app_view_summary" | "app.app_view_chart",
  { appId, pageId, blockId }: AppPlace,
  request: object,
  eyes: AppEyes,
): Promise<T | null> {
  const { call, values } = readApp(
    read,
    ["$1", "$2", "$3", "$4::jsonb"],
    [appId, pageId, blockId, JSON.stringify(request)],
    eyes,
  );
  const { rows } = await client.query<{ result: T | null }>(
    `SELECT ${call} AS result`,
    values,
  );
  return rows[0]!.result;
}

async function selectEntries(
  client: PoolClient,
  place: AppPlace,
  request: object,
  eyes?: AppEyes,
): Promise<Pick<Found, "entries" | "next"> | Refused | null> {
  const found = await select<Found | Refused>(
    client,
    "app.app_entries",
    place,
    request,
    eyes,
  );
  if (!found || "refused" in found) return found;
  const { entries, next, live, editable } = found;
  const calculated = await addFormulas(
    client,
    place,
    live ?? [],
    entries,
    eyes,
  );
  return {
    entries: editable
      ? calculated.map((entry) => ({
          ...entry,
          state: stateOf(place, entry.id, editable, entry.values),
        }))
      : calculated,
    next,
  };
}

const toEntry = ({ values, ...entry }: AppEntry): AppEntry => ({
  ...entry,
  values: Object.fromEntries(
    Object.entries(values).filter(([, value]) => told(value) !== null),
  ),
});

/**
 * One page of the entries, the own ones alone where the app says so. not_found is everything that does not show any to
 * the actor: an app without access, and a page or block that is unknown, held back, taken away or lacks something that
 * it needs, always the same.
 */
export async function listAppEntries(
  reader: AppReader,
  place: AppPlace,
  {
    limit,
    after,
    ...query
  }: AppEntriesQuery & { limit: number; after: AppEntryCursor | null },
  personId?: string,
): Promise<
  | { status: "ok"; items: AppEntry[]; next: AppEntryCursor | null }
  | { status: "not_found" }
  | InvalidQuery
> {
  if (!isAppPlace(place)) return { status: "not_found" };
  const found = await withReader(reader, personId, (client, eyes) =>
    selectEntries(
      client,
      place,
      { ...query, limit, ...(after && { after }) },
      eyes,
    ),
  );
  if (!found) return { status: "not_found" };
  if ("refused" in found) return refuse(reader, found);
  return { status: "ok", items: found.entries.map(toEntry), next: found.next };
}

/**
 * One entry of the page or the view, as selected by a transaction. Undefined when there is nothing to see at all, null
 * for every other id, whether there is such an entry or not.
 */
export async function selectAppEntry(
  client: PoolClient,
  place: AppPlace,
  entryId: string,
  eyes?: AppEyes,
): Promise<AppEntry | null | undefined> {
  if (!isAppPlace(place) || !UUID.test(entryId)) return undefined;
  const found = await selectEntries(
    client,
    place,
    { entry: entryId, limit: 1 },
    eyes,
  );
  if (!found || "refused" in found) return undefined;
  const entry = found.entries[0];
  return entry ? toEntry(entry) : null;
}

/**
 * One entry of a page of kind list, with the values of all of its blocks that the actor sees. Null for every other id,
 * whether there is such an entry or not.
 */
export async function getAppEntry(
  reader: AppReader,
  place: Omit<AppPlace, "blockId">,
  entryId: string,
  personId?: string,
): Promise<AppEntry | null> {
  const entry = await withReader(reader, personId, (client, eyes) =>
    selectAppEntry(client, { ...place, blockId: null }, entryId, eyes),
  );
  return entry ?? null;
}

type Amount = number | string | null;
export type AppEntryGroup = {
  /** Null for the entries without a value. A link has the name of what it leads to alone, a period is as in BaseEntryGroup. */
  value: AppValue | { name: string | null } | null;
  count: number;
  /** By field id what options.summaries of the view asks for, null without any value. */
  summary: Record<string, Amount>;
};
export type AppViewSummary = Omit<AppEntryGroup, "value"> & {
  /** By the group of the view, without those that no shown entry is in. Empty without one. */
  groups: AppEntryGroup[];
  moreGroups: boolean;
};

const toSummary = (summary: Record<string, Amount>) =>
  Object.fromEntries(
    Object.entries(summary).map(([id, amount]) => [id, told(amount)]),
  );

/** How many entries the view in the block shows to the actor, and what it says of them in all and by group. */
export async function summarizeAppView(
  reader: AppReader,
  place: AppPlace & { blockId: string },
  query: Omit<AppEntriesQuery, "sort">,
  personId?: string,
): Promise<
  ({ status: "ok" } & AppViewSummary) | { status: "not_found" } | InvalidQuery
> {
  if (!isAppPlace(place)) return { status: "not_found" };
  const found = await withReader(reader, personId, (client, eyes) =>
    select<AppViewSummary | Refused>(
      client,
      "app.app_view_summary",
      place,
      query,
      eyes,
    ),
  );
  if (!found) return { status: "not_found" };
  if ("refused" in found) return refuse(reader, found);
  const { count, summary, groups, moreGroups } = found;
  return {
    status: "ok",
    count,
    summary: toSummary(summary),
    groups: groups.map((group) => ({
      ...group,
      summary: toSummary(group.summary),
    })),
    moreGroups,
  };
}

/** value as in AppEntryGroup, for a link too. */
export type AppChart = ChartParts<AppValue | { name: string | null }> & {
  count: number;
  /** What is drawn, of all entries. Null without any value. */
  amount: number | null;
};

/** What the chart in the block draws of the entries that it shows to the actor. */
export async function readAppChart(
  reader: AppReader,
  place: AppPlace & { blockId: string },
  query: Omit<AppEntriesQuery, "sort">,
  personId?: string,
): Promise<
  ({ status: "ok" } & AppChart) | { status: "not_found" } | InvalidQuery
> {
  if (!isAppPlace(place)) return { status: "not_found" };
  type Drawn = DrawnParts<AppValue | { name: string | null }> & {
    count: number;
    amount: number | null;
    isCount: boolean;
  };
  const found = await withReader(reader, personId, (client, eyes) =>
    select<Drawn | Refused>(client, "app.app_view_chart", place, query, eyes),
  );
  if (!found) return { status: "not_found" };
  if ("refused" in found) return refuse(reader, found);
  const { count, amount, isCount } = found;
  return {
    status: "ok",
    count,
    amount: finite(amount),
    ...toChartParts(found, isCount),
  };
}
