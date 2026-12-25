import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { hasOptions, type BaseFieldType } from "@/lib/fields/value";
import { instant } from "@/lib/tasks/sql";
import {
  deniedFor,
  fieldSince,
  fieldsOf,
  historyActor,
  NUMBER,
  selectFields,
  type BaseHistoryActor,
  type BaseHistoryField,
  type BaseHistoryKind,
  type Denied,
} from "./history-shared";
import { MAX_NAMED_LINKS } from "./rules";
import { findEntry, UUID, type BaseEntryRef } from "./shared";

/** The single changes in the history of a base, from what to what, see history.ts. */

/** Longer texts are cut in lists, getBaseHistoryChange has all of them. */
export const HISTORY_TEXT_LENGTH = 1_000;

/** A value with the type that its field had then. */
export type BaseHistoryValue = {
  value: string | number | boolean | string[];
  type: BaseFieldType;
  /** Of options and accounts, in the order of the ids in value. */
  names: (string | null)[] | null;
  /** How long the text is that value only has the beginning of, otherwise null. */
  cutFrom: number | null;
};

/** Links or files that came or went. */
export type BaseHistoryList = {
  items: {
    id: string;
    name: string | null;
    /** It is in the trash by now. */
    deleted: boolean;
  }[];
  /** How many more of them there are. */
  more: number;
  /** How many there are that the actor may not see. */
  hidden: number;
  /** How many there are that are deleted. */
  unavailable: number;
};

export type BaseHistoryFieldChange = { field: BaseHistoryField } & (
  | { before: BaseHistoryValue | null; after: BaseHistoryValue | null }
  /** Of links and files, which are no whole lists here. */
  | { added: BaseHistoryList; removed: BaseHistoryList }
);

/** What one operation did to one entry. */
export type BaseHistoryChange = {
  operationId: string;
  entry: {
    id: string;
    tableId: string;
    name: string | null;
    /** It is in the trash by now. */
    deleted: boolean;
  };
  /** discarded: created and then deleted. */
  kind: "created" | "changed" | "deleted" | "restored" | "discarded";
  at: string;
  /** In the order of the fields. For created and discarded what the entry was created with. */
  changes: BaseHistoryFieldChange[];
};

type StoredValue =
  | BaseHistoryValue["value"]
  /** since: the last conversion before it. length: of a text that is cut. */
  | { value: BaseHistoryValue["value"]; since?: string; length?: number };
type ChangeRow = {
  lineId: string;
  operationId: string;
  entryId: string;
  tableId: string;
  name: string | number | null;
  deleted: boolean;
  kind: BaseHistoryChange["kind"];
  seq: string;
  at: string;
  before: Record<string, StoredValue>;
  after: Record<string, StoredValue>;
  lists: Record<string, { added?: BaseHistoryList; removed?: BaseHistoryList }>;
};
/** Where to look, one of line and entry at least. */
type Wanted = {
  line?: string;
  operation?: string;
  entry?: string;
  after?: string | null;
  limit: number;
  /** With all texts and links as they are. */
  whole?: boolean;
};

async function selectChanges(
  client: PoolClient,
  baseId: string,
  wanted: Wanted,
): Promise<{ lineId: string; seq: string; change: BaseHistoryChange }[]> {
  const { rows } = await client.query<ChangeRow>(
    `SELECT line_id AS "lineId", operation_id AS "operationId", entry_id AS "entryId", table_id AS "tableId",
            entry_name AS name, is_trashed AS deleted, kind, seq::text, ${instant("changed_at")} AS at,
            before, after, lists
       FROM app.base_history_changes($1, $2, $3, $4, $5::bigint, $6::integer, $7::integer, $8::integer)`,
    [
      baseId,
      wanted.line ?? null,
      wanted.operation ?? null,
      wanted.entry ?? null,
      wanted.after ?? null,
      wanted.limit,
      wanted.whole ? null : HISTORY_TEXT_LENGTH,
      wanted.whole ? 2_147_483_647 : MAX_NAMED_LINKS,
    ],
  );
  const known = await selectFields(
    client,
    baseId,
    rows.flatMap(({ before, after, lists }) =>
      [before, after, lists].flatMap((values) => Object.keys(values)),
    ),
  );
  /** Null for an empty one. */
  const read = (key: string, stored: StoredValue | undefined) => {
    if (stored === undefined) return null;
    const { value, since, length } =
      typeof stored === "object" && "value" in stored
        ? stored
        : { value: stored };
    const field = known.get(key);
    const { type, options } = field
      ? fieldSince(field, since)
      : { type: "long_text" as const, options: [] };
    return { value, type, options, cutFrom: length ?? null };
  };
  const accountIds = new Set(
    rows.flatMap(({ before, after }) =>
      [before, after].flatMap((values) =>
        Object.entries(values)
          .filter(([key]) => known.get(key)?.type === "person")
          .map(([, value]) => value as string),
      ),
    ),
  );
  const accounts = new Map(
    accountIds.size === 0
      ? []
      : (
          await client.query<{ id: string; name: string }>(
            "SELECT id, name FROM auth_user WHERE id = ANY ($1::uuid[])",
            [[...accountIds]],
          )
        ).rows.map(({ id, name }) => [id, name] as const),
  );
  const toValue = (
    key: string,
    stored: StoredValue | undefined,
  ): BaseHistoryValue | null => {
    const found = read(key, stored);
    if (!found) return null;
    const { options, ...rest } = found;
    const named = hasOptions(rest.type)
      ? new Map(options.map(({ id, name }) => [id, name]))
      : rest.type === "person"
        ? accounts
        : null;
    return {
      ...rest,
      names:
        named &&
        [rest.value].flat().map((id) => named.get(id as string) ?? null),
    };
  };
  const nothing = { items: [], more: 0, hidden: 0, unavailable: 0 };
  return rows.map(({ before, after, lists, ...row }) => ({
    lineId: row.lineId,
    seq: row.seq,
    change: {
      operationId: row.operationId,
      entry: {
        id: row.entryId,
        tableId: row.tableId,
        name: row.name === null ? null : String(row.name),
        deleted: row.deleted,
      },
      kind: row.kind,
      at: row.at,
      changes: fieldsOf(
        known,
        [before, after, lists].flatMap((values) => Object.keys(values)),
      ).map((field) => {
        const list = lists[field.id];
        return list
          ? {
              field,
              added: list.added ?? nothing,
              removed: list.removed ?? nothing,
            }
          : {
              field,
              before: toValue(field.id, before[field.id]),
              after: toValue(field.id, after[field.id]),
            };
      }),
    },
  }));
}

export type BaseHistoryPage = { limit: number; after: string | null };
export type ListBaseHistoryChangesResult =
  | { status: "ok"; items: BaseHistoryChange[]; next: string | null }
  /** no_line: there is none with this id in the base any more. */
  | { status: "no_line" | "invalid_cursor" }
  | Denied;

/** The single changes on a line or of one operation on it, the last one first. */
export function listBaseHistoryChanges(
  actor: Actor,
  baseId: string,
  lineId: string,
  { limit, after, operationId }: BaseHistoryPage & { operationId?: string },
): Promise<ListBaseHistoryChangesResult> {
  return withActingAccount<ListBaseHistoryChangesResult>(
    actor,
    async (client) => {
      const denied = await deniedFor(client, baseId);
      if (denied) return denied;
      const { rows } = UUID.test(lineId)
        ? await client.query(
            "SELECT id FROM base_history_line WHERE id = $1 AND base_id = $2",
            [lineId, baseId],
          )
        : { rows: [] };
      if (!rows[0]) return { status: "no_line" };
      if (after !== null && !NUMBER.test(after)) {
        return { status: "invalid_cursor" };
      }
      if (operationId !== undefined && !UUID.test(operationId)) {
        return { status: "ok", items: [], next: null };
      }
      const found = await selectChanges(client, baseId, {
        line: lineId,
        operation: operationId,
        after,
        limit: limit + 1,
      });
      const page = found.slice(0, limit);
      return {
        status: "ok",
        items: page.map(({ change }) => change),
        next: found.length > limit ? page.at(-1)!.seq : null,
      };
    },
  );
}

/** With the line that it is on. */
export type BaseEntryHistoryChange = BaseHistoryChange & {
  line: { id: string; kind: BaseHistoryKind; actor: BaseHistoryActor };
};
export type ListBaseEntryHistoryResult =
  | { status: "ok"; items: BaseEntryHistoryChange[]; next: string | null }
  | { status: "invalid_cursor" }
  | Denied;

/** What happened to an entry, one change for each operation, the last one first. */
export function listBaseEntryHistory(
  actor: Actor,
  entry: BaseEntryRef,
  { limit, after }: BaseHistoryPage,
): Promise<ListBaseEntryHistoryResult> {
  return withActingAccount<ListBaseEntryHistoryResult>(
    actor,
    async (client) => {
      if (!(await findEntry(client, entry))) return { status: "not_found" };
      const denied = await deniedFor(client, entry.baseId);
      if (denied) return denied;
      if (after !== null && !NUMBER.test(after)) {
        return { status: "invalid_cursor" };
      }
      const found = await selectChanges(client, entry.baseId, {
        entry: entry.entryId,
        after,
        limit: limit + 1,
      });
      const page = found.slice(0, limit);
      const { rows } = await client.query<BaseEntryHistoryChange["line"]>(
        `SELECT l.id, l.kind, ${historyActor("l")} AS actor FROM base_history_line l WHERE l.id = ANY ($1::uuid[])`,
        [page.map(({ lineId }) => lineId)],
      );
      const lines = new Map(rows.map((line) => [line.id, line]));
      return {
        status: "ok",
        items: page.map(({ lineId, change }) => ({
          ...change,
          line: lines.get(lineId)!,
        })),
        next: found.length > limit ? page.at(-1)!.seq : null,
      };
    },
  );
}

/** What one operation did to one entry, with long texts and all links. Null when there is no such change. */
export function getBaseHistoryChange(
  actor: Actor,
  baseId: string,
  operationId: string,
  entryId: string,
): Promise<{ status: "ok"; change: BaseHistoryChange | null } | Denied> {
  return withActingAccount<
    { status: "ok"; change: BaseHistoryChange | null } | Denied
  >(actor, async (client) => {
    const denied = await deniedFor(client, baseId);
    if (denied) return denied;
    if (!UUID.test(operationId) || !UUID.test(entryId)) {
      return { status: "ok", change: null };
    }
    const [found] = await selectChanges(client, baseId, {
      operation: operationId,
      entry: entryId,
      limit: 1,
      whole: true,
    });
    return { status: "ok", change: found?.change ?? null };
  });
}
