import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { hasOptions, type BaseFieldType } from "@/lib/fields/value";
import {
  addLinked,
  comparedAs,
  ENTRY_COLUMNS,
  isMoment,
  loadShape,
  toEntry,
  type BaseEntry,
  type EntryField,
  type EntryRow,
} from "./entry";
import {
  checkConditions,
  invalidQuery,
  isOrdered,
  namedInvalid,
  NOT_A_FIELD,
  type BaseCondition,
  type CheckedCondition,
  type InvalidQuery,
} from "./entry-filter";
import { seesTable } from "./fields";
import {
  MAX_GROUPS,
  MAX_SORT_FIELDS,
  MAX_SUMMARY_FIELDS,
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
};

export type ListBaseEntriesResult =
  | {
      status: "ok";
      items: BaseEntry[];
      /** Where the next page starts; null on the last page. */
      next: BaseEntryCursor | null;
    }
  | { status: "not_found" }
  | InvalidQuery;

/** Checks the filter against the fields and all of their options. */
async function loadConditions(
  client: PoolClient,
  fields: EntryField[],
  conditions: BaseCondition[],
) {
  const named = new Set(conditions.map(({ fieldId }) => fieldId.toLowerCase()));
  const withOptions = fields
    .filter(({ id }) => named.has(id))
    .map(comparedAs)
    .filter((as) => as !== null)
    .filter(({ type }) => hasOptions(type));
  const { rows } =
    withOptions.length > 0
      ? await client.query<{ fieldId: string; ids: string[] }>(
          `SELECT field_id AS "fieldId", json_agg(id) AS ids FROM base_field_option
            WHERE field_id = ANY ($1::uuid[]) GROUP BY field_id`,
          [withOptions.map(({ fieldId }) => fieldId)],
        )
      : { rows: [] };
  return checkConditions(
    conditions,
    fields,
    new Map(rows.map(({ fieldId, ids }) => [fieldId, new Set(ids)])),
  );
}

/** The fields with these ids, each of them once. A list has no order. */
function pickFields(
  fields: EntryField[],
  ids: string[],
  part: "sort" | "fields" | "groupBy" | "summarize",
): InvalidQuery | EntryField[] {
  const picked = new Set<EntryField>();
  for (const key of ids) {
    const field = fields.find(({ id }) => id === key.toLowerCase());
    if (!field) return namedInvalid(part, key, NOT_A_FIELD);
    if (part !== "fields" && comparedAs(field)?.list) {
      return namedInvalid(
        part,
        key,
        "A list cannot be sorted, grouped or summarized.",
      );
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
  NUMERIC.test(cursor.position) &&
  cursor.keys.every(
    (key, n) =>
      key === null ||
      (TEXT_KEYS.includes(comparedAs(order[n]!)?.type ?? "text")
        ? key.isWellFormed() && !key.includes("\0")
        : NUMERIC.test(key)),
  );

/**
 * One page of the entries that match all conditions, in the order of the sort and without one in
 * that of the table. Empty values come last in both directions. The name is always there, of the
 * values only those of the fields named, or all.
 */
export function listBaseEntries(
  actor: Actor,
  baseId: string,
  tableId: string,
  query: {
    filter?: BaseCondition[];
    sort?: BaseSort[];
    fieldIds?: string[];
    limit: number;
    after: BaseEntryCursor | null;
  },
): Promise<ListBaseEntriesResult> {
  return withActingAccount<ListBaseEntriesResult>(actor, async (client) => {
    if (!(await seesTable(client, baseId, tableId))) {
      return { status: "not_found" };
    }
    const shape = await loadShape(client, tableId);
    const { fields } = shape;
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
    const shown =
      query.fieldIds && pickFields(fields, query.fieldIds, "fields");
    if (shown && "status" in shown) return shown;
    const filter = await loadConditions(client, fields, query.filter ?? []);
    if (filter.status !== "ok") return filter;
    if (query.after && !fitsOrder(query.after, order)) {
      return invalidQuery("cursor", "The cursor is not valid.");
    }
    const wanted = shown && new Set(shown.map(({ id }) => id));
    // One extra row tells whether another page follows.
    const { rows } = await client.query<
      EntryRow & Pick<BaseEntryCursor, "keys" | "position">
    >(
      `SELECT $1::uuid AS "tableId", ${ENTRY_COLUMNS}, e.sort_keys AS keys, e.sort_position AS position
         FROM app.base_entry_page($1, $2::jsonb) e`,
      [
        tableId,
        JSON.stringify({
          filter: filter.conditions,
          sort: order.map(({ id }, n) => ({
            field: id,
            direction: sort[n]!.descending ? "desc" : "asc",
          })),
          limit: query.limit + 1,
          ...(query.after && { after: query.after }),
          ...(wanted && { fields: [...wanted, fields[0]!.id] }),
        }),
      ],
    );
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      status: "ok",
      items: await addLinked(
        client,
        tableId,
        shape,
        page.map((row) => toEntry(row, shape, wanted)),
        wanted,
      ),
      next:
        last && rows.length > query.limit
          ? { keys: last.keys, position: last.position, id: last.id }
          : null,
    };
  });
}

/** What the values of a field come to, null without any. A time is ISO 8601 in UTC. */
export type BaseFieldSummary = {
  /** Of a number alone, like the average. */
  sum?: number | null;
  average?: number | null;
  min: number | string | null;
  max: number | string | null;
  /**
   * Of a lookup alone: how many linked targets the values of the entries lack, because the actor may
   * not see them.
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
  /** Only for groups by a link or a lookup: how many linked targets the groups lack for the actor. */
  hidden?: number;
};
export type SummarizeBaseEntriesResult =
  | (Summary & {
      status: "ok";
      /** Whether there are more groups than these. */
      moreGroups: boolean;
    })
  | { status: "not_found" }
  | InvalidQuery;

/** Times as the API tells them, and null for a number beyond what JSON.parse can hold. */
function readSummary(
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
 * How many entries match all conditions, in all and per value of a field, and what the values of
 * some fields come to. An entry with several options or links counts in the group of each. Without the
 * values nobody has, and with at most MAX_GROUPS groups in the order of listBaseEntries.
 */
export function summarizeBaseEntries(
  actor: Actor,
  baseId: string,
  tableId: string,
  query: {
    filter?: BaseCondition[];
    /** interval is for dates and times, a day without it. */
    groupBy?: { fieldId: string; interval?: BaseInterval };
    /** The fields to summarize. */
    fieldIds?: string[];
  },
): Promise<SummarizeBaseEntriesResult> {
  return withActingAccount<SummarizeBaseEntriesResult>(
    actor,
    async (client) => {
      if (!(await seesTable(client, baseId, tableId))) {
        return { status: "not_found" };
      }
      const { fields } = await loadShape(client, tableId);
      const summarized = pickFields(fields, query.fieldIds ?? [], "summarize");
      if ("status" in summarized) return summarized;
      if (summarized.length > MAX_SUMMARY_FIELDS) {
        return invalidQuery(
          "summarize",
          `At most ${MAX_SUMMARY_FIELDS} fields.`,
        );
      }
      const other = summarized.find(
        (field) => !isOrdered(comparedAs(field)?.type ?? "number"),
      );
      if (other) {
        return namedInvalid(
          "summarize",
          other.id,
          "Only a number, a date or a time has a summary.",
        );
      }
      const { groupBy } = query;
      if (groupBy) {
        const group = pickFields(fields, [groupBy.fieldId], "groupBy");
        if ("status" in group) return group;
        const type = comparedAs(group[0]!)?.type;
        if (type === "long_text") {
          return namedInvalid(
            "groupBy",
            groupBy.fieldId,
            "A long text forms no groups.",
          );
        }
        if (groupBy.interval && type && type !== "date" && !isMoment(type)) {
          return invalidQuery("interval", "Only a date or a time has periods.");
        }
      }
      const filter = await loadConditions(client, fields, query.filter ?? []);
      if (filter.status !== "ok") return filter;
      const request: {
        filter: CheckedCondition[];
        fields: string[];
        group?: object;
      } = {
        filter: filter.conditions,
        fields: summarized.map(({ id }) => id),
        ...(groupBy && {
          group: {
            field: groupBy.fieldId.toLowerCase(),
            interval: groupBy.interval,
            // One extra group tells whether there are more.
            limit: MAX_GROUPS + 1,
          },
        }),
      };
      const { rows } = await client.query<{ result: Summary }>(
        "SELECT app.base_entry_summary($1, $2::jsonb) AS result",
        [tableId, JSON.stringify(request)],
      );
      const { count, summary, groups, hidden } = rows[0]!.result;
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
      };
    },
  );
}
