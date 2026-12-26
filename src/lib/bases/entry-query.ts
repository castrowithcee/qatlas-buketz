import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { type BaseFieldType, holdsNoValue } from "@/lib/fields/value";
import { addDescriptions } from "./entry-descriptions";
import {
  addLinked,
  comparedAs,
  ENTRY_COLUMNS,
  isMoment,
  loadOptionIds,
  loadShape,
  toEntry,
  withoutPending,
  type BaseEntry,
  type EntryField,
  type EntryRow,
  type EntryShape,
} from "./entry";
import {
  checkConditions,
  checkFilter,
  filterConditions,
  groupConditions,
  invalidQuery,
  namedInvalid,
  NOT_A_FIELD,
  type BaseCondition,
  type BaseFilter,
  type BaseGroupValue,
  type CheckedCondition,
  type CheckedFilter,
  type InvalidQuery,
  type TooSlowQuery,
} from "./entry-filter";
import { addWithoutAccount } from "./entry-without-account";
import { seesTable } from "./fields";
import {
  loadResultSets,
  startReading,
  type FormulaReading,
} from "./formula-live";
import { addFormulas } from "./formula-results";
import { TooSlow } from "./formula-sources";
import {
  MAX_GROUPS,
  MAX_SORT_FIELDS,
  MAX_SUMMARY_FIELDS,
  MAX_WINDOW_ENTRIES,
  type BaseInterval,
} from "./rules";

/**
 * Many entries of a table: pages of them, how many there are, their groups and what their values
 * come to. The functions app.base_entry_page and app.base_entry_summary read them and check
 * project.view in the base once.
 */

export type BaseSort = { fieldId: string; descending: boolean };

/** The place of an entry in an order; keys has one for each field of the sort, null for an empty value. */
export type BaseEntryCursor = {
  keys: (string | null)[];
  position: string;
  id: string;
  /** The time as ISO 8601 that formulas in the filter or the sort were calculated with. */
  now?: string;
};

type Pending = {
  /**
   * How many entries wait for their formulas to be calculated again, with those that lookups read these
   * from, missing without any. Their values are told as they are, but filters, orders, groups and
   * summaries can be behind.
   */
  pendingEntries?: number;
};
export type ListBaseEntriesResult =
  | ({
      status: "ok";
      items: BaseEntry[];
      /** Where the next page starts; null on the last page. */
      next: BaseEntryCursor | null;
    } & Pending)
  | { status: "not_found" }
  | InvalidQuery
  | TooSlowQuery;

export type Filter = BaseCondition[] | BaseFilter;

export async function countPending(
  client: PoolClient,
  tableId: string,
  { fields }: Pick<EntryShape, "fields">,
): Promise<Pending> {
  const isKept = fields.some(({ kept }) => kept);
  const read = fields.flatMap(({ lookup }) =>
    lookup?.result && lookup.fieldId ? lookup.fieldId : [],
  );
  if (!isKept && read.length === 0) return {};
  const { rows } = await client.query<{ count: number }>(
    `SELECT COALESCE(sum(app.base_pending_count(t.id)), 0)::integer AS count
       FROM (SELECT $1::uuid AS id UNION SELECT f.table_id FROM base_field f WHERE f.id = ANY ($2::uuid[])) t`,
    [tableId, read],
  );
  const { count } = rows[0]!;
  return count > 0 ? { pendingEntries: count } : {};
}

/** Checks the filter against the fields and all of their options. */
export async function loadFilter(
  client: PoolClient,
  fields: EntryField[],
  filter: Filter = [],
) {
  const named = filterConditions(filter).map(({ fieldId }) => fieldId);
  return checkFilter(
    filter,
    fields,
    await loadOptionIds(client, fields, named),
  );
}

/** The fields with these ids, each of them once. A list has no order. */
export function pickFields(
  fields: EntryField[],
  ids: string[],
  part: "sort" | "fields" | "groupBy" | "summarize",
): InvalidQuery | EntryField[] {
  const picked = new Set<EntryField>();
  for (const key of ids) {
    const field = fields.find(({ id }) => id === key.toLowerCase());
    if (!field) return namedInvalid(part, key, NOT_A_FIELD);
    if (part !== "fields" && holdsNoValue(field.type)) {
      return namedInvalid(part, key, "A button holds no value.");
    }
    const as = comparedAs(field);
    if ((part === "sort" || part === "groupBy") && as?.list) {
      return namedInvalid(part, key, "A list cannot be sorted or grouped.");
    }
    picked.add(field);
  }
  return [...picked];
}

const NUMERIC = /^-?\d{1,400}(\.\d{1,400})?$/;
const TEXT_KEYS: readonly BaseFieldType[] = [
  "text",
  "long_text",
  "url",
  "email",
  "date",
  "person",
  "created_by",
  "updated_by",
  "link",
];

/** Whether the database can read the cursor as a place in this order. */
const fitsOrder = (cursor: BaseEntryCursor, order: EntryField[]) =>
  cursor.keys.length === order.length &&
  !Number.isNaN(Date.parse(cursor.now ?? "1970-01-01")) &&
  NUMERIC.test(cursor.position) &&
  cursor.keys.every(
    (key, n) =>
      key === null ||
      (TEXT_KEYS.includes(comparedAs(order[n]!)?.type ?? "text")
        ? key.isWellFormed() && !key.includes("\0")
        : NUMERIC.test(key)),
  );

type EntriesQuery = {
  /** A list of conditions has to be met as a whole. */
  filter?: Filter;
  sort?: BaseSort[];
  fieldIds?: string[];
  /** Only entries that somebody added without an account. */
  withoutAccount?: boolean;
  /** Whether the entries come with their descriptions. */
  descriptions?: boolean;
  limit: number;
  /** Shared with the other queries of a request. */
  reading?: FormulaReading;
};

/** Several of them hold what is in each. */
type Group = BaseGroupValue | BaseGroupValue[];

/** What a query that needs too much of the formulas answers instead. */
export async function inTime<T>(
  read: () => Promise<T>,
): Promise<T | TooSlowQuery> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof TooSlow) return { status: "too_slow" };
    throw error;
  }
}

/** The ids of the fields that the conditions name. */
export const fieldsIn = (filter: CheckedFilter) =>
  (Array.isArray(filter) ? filter : filter.conditions).flatMap((part) =>
    "conditions" in part
      ? part.conditions.map(({ field }) => field)
      : part.field,
  );

/**
 * One page of the entries that match the filter, in the order of the sort and without one in
 * that of the table. Empty values come last in both directions. The name is always there, of the
 * values only those of the fields named, or all.
 */
export const listBaseEntries = (
  actor: Actor,
  baseId: string,
  tableId: string,
  query: EntriesQuery & { after: BaseEntryCursor | null },
) => readEntries(actor, baseId, tableId, query);

/**
 * The same from any place on: up to MAX_WINDOW_ENTRIES entries behind the first `offset` ones, of
 * all, of one group of summarizeBaseEntries or of a part of readBaseChart, see chartGroup. Entries
 * that others add or remove meanwhile move the places, so whoever needs all entries follows the
 * cursor of listBaseEntries instead.
 */
export async function readBaseEntries(
  actor: Actor,
  baseId: string,
  tableId: string,
  query: EntriesQuery & { offset: number; group?: Group },
): Promise<
  | { status: "ok"; items: BaseEntry[] }
  | Exclude<ListBaseEntriesResult, { status: "ok" }>
> {
  const { offset, limit } = query;
  if (!Number.isInteger(offset) || offset < 0 || offset > 2 ** 31 - 1) {
    throw new RangeError("The offset is not a place in a table");
  }
  if (limit > MAX_WINDOW_ENTRIES) {
    throw new RangeError(`At most ${MAX_WINDOW_ENTRIES} entries`);
  }
  const page = await readEntries(actor, baseId, tableId, {
    ...query,
    after: null,
  });
  return page.status === "ok" ? { status: "ok", items: page.items } : page;
}

/** Refuses a group that summarizeBaseEntries would not form. */
export function checkGroup(
  fields: EntryField[],
  { fieldId, interval }: Pick<BaseGroupValue, "fieldId" | "interval">,
): InvalidQuery | EntryField {
  const group = pickFields(fields, [fieldId], "groupBy");
  if ("status" in group) return group;
  const type = comparedAs(group[0]!)?.type;
  if (type === "long_text") {
    return namedInvalid("groupBy", fieldId, "A long text forms no groups.");
  }
  if (interval && type && type !== "date" && !isMoment(type)) {
    return invalidQuery("interval", "Only a date or a time has periods.");
  }
  return group[0]!;
}

type PageQuery = Omit<EntriesQuery, "limit" | "descriptions"> & {
  after: BaseEntryCursor | null;
  group?: Group;
};

/** Checks what a page is asked for and turns it into the request of app.base_entry_page. */
async function preparePage(
  client: PoolClient,
  baseId: string,
  tableId: string,
  query: PageQuery,
) {
  const { after } = query;
  if (!(await seesTable(client, baseId, tableId))) {
    return { status: "not_found" } as const;
  }
  const shape = await loadShape(client, tableId);
  const { fields } = shape;
  if (fields.length === 0) return { status: "not_found" } as const;
  const sort = query.sort ?? [];
  const order = pickFields(
    fields,
    sort.map(({ fieldId }) => fieldId),
    "sort",
  );
  if ("status" in order) return order;
  if (order.length < sort.length) {
    return invalidQuery("sort", "A field is named twice.");
  }
  if (order.length > MAX_SORT_FIELDS) {
    return invalidQuery("sort", `At most ${MAX_SORT_FIELDS} fields.`);
  }
  const shown = query.fieldIds && pickFields(fields, query.fieldIds, "fields");
  if (shown && "status" in shown) return shown;
  const filter = await loadFilter(client, fields, query.filter);
  if (filter.status !== "ok") return filter;
  const within: CheckedCondition[] = [];
  for (const group of [query.group ?? []].flat()) {
    const field = checkGroup(fields, group);
    if ("status" in field) return field;
    const checked = checkConditions(
      groupConditions(field, group),
      fields,
      await loadOptionIds(client, fields, [field.id]),
    );
    if (checked.status !== "ok") {
      return invalidQuery("groupBy", checked.message);
    }
    within.push(...checked.conditions);
  }
  if (after && !fitsOrder(after, order)) {
    return invalidQuery("cursor", "The cursor is not valid.");
  }
  const wanted = shown && new Set(shown.map(({ id }) => id));
  // Every page follows the same time, otherwise entries would change their place between two of them.
  const reading =
    query.reading ??
    startReading([], after?.now ? new Date(after.now) : undefined);
  const results = await loadResultSets(
    client,
    tableId,
    fields,
    [
      ...fieldsIn(filter.filter),
      ...fieldsIn(within),
      ...order.map(({ id }) => id),
    ],
    filter.filter,
    reading,
  );
  return {
    status: "ok",
    shape,
    wanted,
    reading,
    request: {
      filter: filter.filter,
      within,
      sort: order.map(({ id }, n) => ({
        field: id,
        direction: sort[n]!.descending ? "desc" : "asc",
      })),
      ...(after && { after }),
      ...(query.withoutAccount && { withoutAccount: true }),
      ...(wanted && { fields: [...wanted, fields[0]!.id] }),
      results,
    },
  } as const;
}

function readEntries(
  actor: Actor,
  baseId: string,
  tableId: string,
  query: PageQuery &
    Pick<EntriesQuery, "limit" | "descriptions"> & { offset?: number },
): Promise<ListBaseEntriesResult> {
  const read = async (client: PoolClient): Promise<ListBaseEntriesResult> => {
    const prepared = await preparePage(client, baseId, tableId, query);
    if (prepared.status !== "ok") return prepared;
    const { shape, wanted, reading, request } = prepared;
    // One extra row tells whether another page follows.
    const { rows } = await client.query<
      EntryRow & Pick<BaseEntryCursor, "keys" | "position">
    >(
      `SELECT $1::uuid AS "tableId", ${ENTRY_COLUMNS}, e.sort_keys AS keys, e.sort_position AS position
         FROM app.base_entry_page($1, $2::jsonb) e`,
      [
        tableId,
        JSON.stringify({
          ...request,
          limit: query.limit + 1,
          ...(query.offset && { offset: query.offset }),
        }),
      ],
    );
    const page = await withoutPending(
      client,
      shape,
      rows.slice(0, query.limit),
    );
    const last = page.at(-1);
    const entries = await addWithoutAccount(
      client,
      page.map((row) => toEntry(row, shape, wanted)),
    );
    const linked = await addLinked(
      client,
      tableId,
      shape,
      query.descriptions ? await addDescriptions(client, entries) : entries,
      wanted,
    );
    return {
      status: "ok",
      items: await addFormulas(client, tableId, shape, linked, wanted, reading),
      ...(await countPending(client, tableId, shape)),
      next:
        last && rows.length > query.limit
          ? {
              keys: last.keys,
              position: last.position,
              id: last.id,
              ...(request.results && { now: reading.now.toISOString() }),
            }
          : null,
    };
  };
  return inTime(() => withActingAccount(actor, read));
}

/**
 * How many entries stand before this one in what readBaseEntries reads, null when it is not among them.
 *
 * shortcut: goes through all entries that match, count only those before it once that takes too long.
 */
export function findBaseEntryOffset(
  actor: Actor,
  baseId: string,
  tableId: string,
  entryId: string,
  query: Pick<
    EntriesQuery,
    "filter" | "sort" | "reading" | "withoutAccount"
  > & {
    group?: Group;
  },
): Promise<
  | { status: "ok"; offset: number | null }
  | Exclude<ListBaseEntriesResult, { status: "ok" }>
> {
  return inTime(() =>
    withActingAccount(actor, async (client) => {
      const prepared = await preparePage(client, baseId, tableId, {
        ...query,
        after: null,
      });
      if (prepared.status !== "ok") return prepared;
      const { rows } = await client.query<{ offset: number }>(
        `SELECT (e.n - 1)::integer AS "offset"
           FROM app.base_entry_page($1, $2::jsonb) WITH ORDINALITY
             AS e (id, version, doc, created_at, created_by, updated_at, updated_by, sort_keys, sort_position, n)
          WHERE e.id::text = $3`,
        [
          tableId,
          JSON.stringify({
            ...prepared.request,
            // Without the values.
            fields: [],
            limit: 2 ** 31 - 1,
          }),
          entryId.toLowerCase(),
        ],
      );
      return { status: "ok" as const, offset: rows[0]?.offset ?? null };
    }),
  );
}

/** What the values of a field come to, null without any. A time is ISO 8601 in UTC. */
export type BaseFieldSummary = {
  /** How many entries have a value, which 0 and false are. */
  filled: number;
  /** Of a number alone, like the average. */
  sum?: number | null;
  average?: number | null;
  /** Of a number, a date or a time alone, like the largest. */
  min?: number | string | null;
  max?: number | string | null;
  /**
   * Of a link or a lookup how many linked targets the values of the entries lack, because the actor may
   * not see them. Of a formula that is not kept at how many entries its result is unavailable for that.
   */
  hidden?: number;
};
export type BaseEntryGroup = {
  /** Null for the entries without a value, a period as YYYY-MM-DD, YYYY-MM or YYYY. */
  value: string | number | boolean | null;
  /** Of a link alone: the name or title of what value is the id of. */
  name?: string | null;
  count: number;
  summary: Record<string, BaseFieldSummary>;
};
type Summary = {
  count: number;
  /** By field id. */
  summary: Record<string, BaseFieldSummary>;
  /** Empty without a field to group by. */
  groups: BaseEntryGroup[];
  /** Only for groups by something that a summary tells it of: how much the groups lack in the same way. */
  hidden?: number;
};
export type SummarizeBaseEntriesResult =
  | (Summary & {
      status: "ok";
      /** Whether there are more groups than these. */
      moreGroups: boolean;
    } & Pending)
  | { status: "not_found" }
  | InvalidQuery
  | TooSlowQuery;

/** Times as the API tells them, and null for a number beyond what JSON.parse can hold. */
export function readSummary(
  summary: Summary["summary"],
  fields: EntryField[],
): Summary["summary"] {
  return Object.fromEntries(
    fields.map((field) => [
      field.id,
      Object.fromEntries(
        Object.entries(summary[field.id]!).map(([name, value]) => [
          name,
          typeof value === "string" && isMoment(comparedAs(field)!.type)
            ? new Date(value).toISOString()
            : typeof value === "number" && !Number.isFinite(value)
              ? null
              : value,
        ]),
      ) as BaseFieldSummary,
    ]),
  );
}

/**
 * How many entries match the filter, in all and per value of a field, and what the values of
 * some fields come to. An entry with several options or links counts in the group of each. Without the
 * values nobody has, and with at most MAX_GROUPS groups in the order of listBaseEntries.
 */
export function summarizeBaseEntries(
  actor: Actor,
  baseId: string,
  tableId: string,
  query: {
    filter?: Filter;
    /** interval is for dates and times, a day without it. The group without a value is always last. */
    groupBy?: {
      fieldId: string;
      interval?: BaseInterval;
      descending?: boolean;
    };
    /** The fields to summarize, of any type. */
    fieldIds?: string[];
    /** As in listBaseEntries. */
    withoutAccount?: boolean;
    reading?: FormulaReading;
  },
): Promise<SummarizeBaseEntriesResult> {
  const read = async (
    client: PoolClient,
  ): Promise<SummarizeBaseEntriesResult> => {
    if (!(await seesTable(client, baseId, tableId))) {
      return { status: "not_found" };
    }
    const { fields } = await loadShape(client, tableId);
    if (fields.length === 0) return { status: "not_found" };
    const summarized = pickFields(fields, query.fieldIds ?? [], "summarize");
    if ("status" in summarized) return summarized;
    if (summarized.length > MAX_SUMMARY_FIELDS) {
      return invalidQuery("summarize", `At most ${MAX_SUMMARY_FIELDS} fields.`);
    }
    const { groupBy } = query;
    const group = groupBy && checkGroup(fields, groupBy);
    if (group && "status" in group) return group;
    const filter = await loadFilter(client, fields, query.filter);
    if (filter.status !== "ok") return filter;
    const request: {
      filter: CheckedFilter;
      fields: string[];
      group?: object;
      results?: object;
      withoutAccount?: boolean;
    } = {
      filter: filter.filter,
      ...(query.withoutAccount && { withoutAccount: true }),
      fields: summarized.map(({ id }) => id),
      ...(groupBy && {
        group: {
          field: groupBy.fieldId.toLowerCase(),
          interval: groupBy.interval,
          direction: groupBy.descending ? "desc" : "asc",
          // One extra group tells whether there are more.
          limit: MAX_GROUPS + 1,
        },
      }),
      results: await loadResultSets(
        client,
        tableId,
        fields,
        [
          ...fieldsIn(filter.filter),
          ...summarized.map(({ id }) => id),
          ...(group ? [group.id] : []),
        ],
        filter.filter,
        query.reading ?? startReading(),
      ),
    };
    const { rows } = await client.query<{ result: Summary | null }>(
      "SELECT app.base_entry_summary($1, $2::jsonb) AS result",
      [tableId, JSON.stringify(request)],
    );
    const { result } = rows[0]!;
    // The table was deleted meanwhile.
    if (!result) return { status: "not_found" };
    const { count, summary, groups, hidden } = result;
    const shown = groups.slice(0, MAX_GROUPS).map((group) => ({
      ...group,
      summary: readSummary(group.summary, summarized),
    }));
    // The database puts the empty value in front, so that the limit never cuts it off.
    if (shown[0]?.value === null) shown.push(shown.shift()!);
    return {
      status: "ok",
      count,
      summary: readSummary(summary, summarized),
      groups: shown,
      ...(hidden !== undefined && { hidden }),
      moreGroups: groups.length > MAX_GROUPS,
      ...(await countPending(client, tableId, { fields })),
    };
  };
  return inTime(() => withActingAccount(actor, read));
}
