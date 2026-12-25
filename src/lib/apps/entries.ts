import type { Actor } from "@/lib/auth/actor";
import {
  invalidQuery,
  namedInvalid,
  type BaseFilter,
  type InvalidQuery,
} from "@/lib/bases/entry-filter";
import type { BaseSort } from "@/lib/bases/entry-query";
import { UUID } from "@/lib/bases/shared";
import { withActingAccount } from "@/lib/db";

/**
 * The entries that an app shows to whoever uses it. The database finds them by the published app alone, see
 * app.app_entries: which of them, which of their fields and in which order. What is asked for here only narrows that
 * down, and only by fields that are shown. Nothing here adds to its answers.
 */

/** Null without a block: the entries of a page of kind list, else those of the view in the block. */
export type AppPlace = {
  appId: string;
  pageId: string;
  blockId: string | null;
};

export type AppOption = { id: string; name: string; color: string };
export type AppPerson = { id: string; name: string };
/** A time is ISO 8601 in UTC. A link has the names of what it leads to. */
export type AppValue = string | number | boolean | AppOption | AppPerson;
export type AppEntry = {
  id: string;
  /** Null when it is empty. */
  name: string | null;
  /** By field id those that are shown, without the empty ones and those that the actor may not see. */
  values: Record<string, AppValue | AppValue[]>;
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
        ? "A list cannot be sorted."
        : "The comparison does not fit the field.",
  );
}

/** Null for a number beyond what JSON.parse can hold. */
const told = <T>(value: T): T | null =>
  value === Infinity || value === -Infinity ? null : value;

type Found = { entries: AppEntry[]; next: AppEntryCursor | null };

async function select<T>(
  actor: Actor,
  read: "app.app_entries" | "app.app_view_summary",
  { appId, pageId, blockId }: AppPlace,
  request: object,
): Promise<T | null> {
  if (!UUID.test(appId)) return null;
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ result: T | null }>(
      `SELECT ${read}($1, $2, $3, $4::jsonb) AS result`,
      [appId, pageId, blockId, JSON.stringify(request)],
    );
    return rows[0]!.result;
  });
}

const toEntry = ({ id, name, values }: AppEntry): AppEntry => ({
  id,
  name,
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
  actor: Actor,
  place: AppPlace,
  {
    limit,
    after,
    ...query
  }: AppEntriesQuery & { limit: number; after: AppEntryCursor | null },
): Promise<
  | { status: "ok"; items: AppEntry[]; next: AppEntryCursor | null }
  | { status: "not_found" }
  | InvalidQuery
> {
  const found = await select<Found | Refused>(actor, "app.app_entries", place, {
    ...query,
    limit,
    ...(after && { after }),
  });
  if (!found) return { status: "not_found" };
  if ("refused" in found) return toInvalid(found);
  return { status: "ok", items: found.entries.map(toEntry), next: found.next };
}

/**
 * One entry of a page of kind list, with the values of all of its blocks that the actor sees. Null for every other id,
 * whether there is such an entry or not.
 */
export async function getAppEntry(
  actor: Actor,
  place: Omit<AppPlace, "blockId">,
  entryId: string,
): Promise<AppEntry | null> {
  if (!UUID.test(entryId)) return null;
  const found = await select<Found>(
    actor,
    "app.app_entries",
    { ...place, blockId: null },
    { entry: entryId, limit: 1 },
  );
  const entry = found?.entries[0];
  return entry ? toEntry(entry) : null;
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
  /** By the group of the view, those of a board with its empty columns. Empty without one. */
  groups: AppEntryGroup[];
  moreGroups: boolean;
};

const toSummary = (summary: Record<string, Amount>) =>
  Object.fromEntries(
    Object.entries(summary).map(([id, amount]) => [id, told(amount)]),
  );

/** How many entries the view in the block shows to the actor, and what it says of them in all and by group. */
export async function summarizeAppView(
  actor: Actor,
  place: AppPlace & { blockId: string },
  query: Omit<AppEntriesQuery, "sort">,
): Promise<
  ({ status: "ok" } & AppViewSummary) | { status: "not_found" } | InvalidQuery
> {
  const found = await select<AppViewSummary | Refused>(
    actor,
    "app.app_view_summary",
    place,
    query,
  );
  if (!found) return { status: "not_found" };
  if ("refused" in found) return toInvalid(found);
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
