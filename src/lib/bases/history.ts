import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { hasOptions, type BaseFieldType } from "@/lib/fields/value";
import { clientHasPlacePermission } from "@/lib/permissions";
import { entryActor, instant, type EntryActor } from "@/lib/tasks/sql";
import { MAX_NAMED_LINKS } from "./rules";
import { findEntry, UUID, type BaseEntryRef } from "./shared";

/**
 * The history of the entries of a base: what everybody did to them, from what to what. The database writes it with
 * every change, see app.keep_base_history. It joins what one operation did to an entry to one change, and operations
 * of the same actor to one line. Reading needs project.history in the base.
 */

/** Longer texts are cut in lists, getBaseHistoryChange has all of them. */
export const HISTORY_TEXT_LENGTH = 1_000;

export type BaseHistoryKind =
  | "edit"
  | "import"
  /** Of the type of a field. */
  | "conversion"
  | "undo";

export type BaseHistoryActor = EntryActor & {
  /** Null for a person, and for a token that is gone. */
  tokenId: string | null;
  /** The rule that acted for the account. Its id is null for whoever does not manage the base, and once it is deleted. */
  automation: { id: string | null } | null;
};

export type BaseHistoryField = {
  /** The id of a field, description for the text of the entry and files for those attached to it. */
  id: string;
  /** Null for description and files. */
  name: string | null;
  /** The present one, null for description and files. */
  type: BaseFieldType | null;
  /** It is in the trash. */
  deleted: boolean;
};

export type BaseHistoryLine = {
  id: string;
  kind: BaseHistoryKind;
  actor: BaseHistoryActor;
  /** Those with changes, in their order. */
  tables: { id: string; name: string }[];
  /** ISO 8601 in UTC, of the first and the last change. */
  startedAt: string;
  endedAt: string;
  /** How many different entries it created and so on. The same one can be in several of them. */
  created: number;
  changed: number;
  deleted: number;
  restored: number;
  operations: number;
  fields: BaseHistoryField[];
  /** Of a conversion alone. */
  conversion: {
    fieldId: string;
    from: BaseFieldType;
    to: BaseFieldType;
  } | null;
  /** The lines that took it back, or only one operation of it. */
  undoneBy: {
    lineId: string;
    operationId: string | null;
    actor: BaseHistoryActor;
    at: string;
  }[];
};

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

type Denied = { status: "not_found" | "forbidden" };

async function deniedFor(
  client: PoolClient,
  baseId: string,
): Promise<Denied | null> {
  const may = (permission: "project.view" | "project.history") =>
    clientHasPlacePermission(client, "base", baseId, permission);
  if (!UUID.test(baseId) || !(await may("project.view"))) {
    return { status: "not_found" };
  }
  return (await may("project.history")) ? null : { status: "forbidden" };
}

const historyActor = (row: string) =>
  `(${entryActor(row)}::jsonb || jsonb_build_object('tokenId', ${row}.created_by_token, 'automation',
     CASE WHEN ${row}.automation_id IS NOT NULL THEN
       (SELECT jsonb_build_object('id', r.id) FROM (SELECT) one LEFT JOIN automation r ON r.id = ${row}.automation_id) END))`;

/** A field with what its values were before each of its conversions, the oldest first. */
type KnownField = BaseHistoryField & {
  type: BaseFieldType;
  options: { id: string; name: string }[];
  conversions: Pick<KnownField, "id" | "type" | "options">[];
};

/** In their order. A field that was deleted for good is missing. */
async function selectFields(
  client: PoolClient,
  baseId: string,
  keys: Iterable<string>,
): Promise<Map<string, KnownField>> {
  const ids = [...new Set(keys)].filter((key) => UUID.test(key));
  if (ids.length === 0) return new Map();
  const { rows } = await client.query<KnownField>(
    `SELECT id, name, type, is_trashed AS deleted, options, conversions
       FROM app.base_history_fields($1, $2::text[])`,
    [baseId, ids],
  );
  return new Map(rows.map((field) => [field.id, field]));
}

/** What the field was after one of its conversions, or before all of them. */
function fieldSince(field: KnownField, conversionId?: string) {
  const { conversions } = field;
  // Not found is -1, and the first one tells what was before.
  return (
    conversions[conversions.findIndex(({ id }) => id === conversionId) + 1] ??
    field
  );
}

const shownField = ({ id, name, type, deleted }: KnownField) => ({
  id,
  name,
  type,
  deleted,
});
const OWN_KEYS = ["description", "files"];
const ownField = (id: string): BaseHistoryField => ({
  id,
  name: null,
  type: null,
  deleted: false,
});

function fieldsOf(
  known: Map<string, KnownField>,
  keys: string[],
): BaseHistoryField[] {
  return [
    ...[...known.values()]
      .filter(({ id }) => keys.includes(id))
      .map(shownField),
    ...OWN_KEYS.filter((key) => keys.includes(key)).map(ownField),
  ];
}

export type BaseHistoryFilter = {
  tableId?: string;
  /** What this account did in person. */
  accountId?: string;
  tokenId?: string;
  /** ISO 8601, with something in between. to does not belong to it. */
  from?: string;
  to?: string;
};

export type ListBaseHistoryResult =
  | { status: "ok"; items: BaseHistoryLine[]; next: string | null }
  | { status: "invalid_cursor" }
  | Denied;

const NUMBER = /^\d{1,18}$/;

/**
 * The lines of a base, the one with the last change first. One that goes on while somebody reads moves to the front.
 * after: next of the page before.
 */
export function listBaseHistory(
  actor: Actor,
  baseId: string,
  {
    limit,
    after,
    ...filter
  }: BaseHistoryFilter & { limit: number; after: string | null },
): Promise<ListBaseHistoryResult> {
  return withActingAccount<ListBaseHistoryResult>(actor, async (client) => {
    const denied = await deniedFor(client, baseId);
    if (denied) return denied;
    let last: { at: string; id: string } | undefined;
    if (after !== null) {
      const found = NUMBER.test(after)
        ? await client.query<{ at: string; id: string }>(
            "SELECT ended_at::text AS at, id::text FROM base_history_part WHERE base_id = $1 AND id = $2",
            [baseId, after],
          )
        : { rows: [] };
      last = found.rows[0];
      if (!last) return { status: "invalid_cursor" };
    }
    const ids = [filter.tableId, filter.accountId, filter.tokenId];
    if (ids.some((id) => id !== undefined && !UUID.test(id))) {
      return { status: "ok", items: [], next: null };
    }
    const { rows } = await client.query<
      Omit<BaseHistoryLine, "fields" | "conversion"> & {
        rest: {
          cursor: string;
          fieldKeys: string[];
          conversion: { id: string; fieldId: string } | null;
        };
      }
    >(
      // The last part of a line stands for it. OFFSET 0 has the parts walked from the end until the page is full,
      // where a join would compare all parts of a long line with each other.
      `SELECT l.id, l.kind, ${historyActor("l")} AS actor, n.tables, n."startedAt", n."endedAt",
              n.created, n.changed, n.deleted, n.restored, n.operations,
              json_build_object('cursor', p.id::text, 'fieldKeys', n."fieldKeys", 'conversion', CASE WHEN l.kind = 'conversion' THEN (
                SELECT json_build_object('id', c.id, 'fieldId', c.field_id)
                  FROM base_history_part x JOIN base_history_conversion c ON c.id = x.operation_id
                 WHERE x.line_id = l.id LIMIT 1) END) AS rest,
              (SELECT COALESCE(json_agg(json_build_object(
                        'lineId', back.id, 'operationId', back.undoes_operation, 'actor', ${historyActor("back")},
                        'at', ${instant("back.created_at")}) ORDER BY back.seq), '[]')
                 FROM base_history_line back WHERE back.undoes = l.id) AS "undoneBy"
         FROM (
           SELECT p.id, p.line_id, p.ended_at
             FROM (SELECT x.id, x.line_id, x.ended_at FROM base_history_part x
                    WHERE x.base_id = $1 AND x.ended_at >= COALESCE($7::timestamptz, '-infinity')
                      AND (x.ended_at, x.id) < (COALESCE($2::timestamptz, 'infinity'), COALESCE($3::bigint, 0))
                    ORDER BY x.ended_at DESC, x.id DESC OFFSET 0) p
            CROSS JOIN LATERAL (SELECT x.* FROM base_history_line x WHERE x.id = p.line_id OFFSET 0) l
            WHERE ($4::uuid IS NULL OR EXISTS (
                    SELECT 1 FROM base_history_part x WHERE x.line_id = l.id AND x.table_id = $4::uuid))
              AND ($5::uuid IS NULL OR l.created_by = $5::uuid AND l.token_name IS NULL AND l.automation_id IS NULL)
              AND ($6::uuid IS NULL OR l.created_by_token = $6::uuid)
              AND p.id = (SELECT x.id FROM base_history_part x WHERE x.line_id = p.line_id
                           ORDER BY x.ended_at DESC, x.id DESC LIMIT 1)
              AND (COALESCE($7::timestamptz, $8::timestamptz) IS NULL OR (
                    SELECT true FROM base_history_part x
                     WHERE x.line_id = p.line_id AND x.ended_at >= COALESCE($7::timestamptz, '-infinity')
                       AND x.started_at < COALESCE($8::timestamptz, 'infinity') LIMIT 1))
              AND (SELECT sum(x.changes) FROM base_history_part x WHERE x.line_id = p.line_id) > 0
            ORDER BY p.ended_at DESC, p.id DESC LIMIT $9) p
         JOIN base_history_line l ON l.id = p.line_id
        CROSS JOIN LATERAL (
          SELECT sum(o.created)::integer AS created, sum(o.changed)::integer AS changed,
                 sum(o.deleted)::integer AS deleted, sum(o.restored)::integer AS restored,
                 (count(*) FILTER (WHERE o.changes > 0))::integer AS operations,
                 ${instant("min(o.started_at)")} AS "startedAt", ${instant("max(o.ended_at)")} AS "endedAt",
                 (SELECT COALESCE(json_agg(json_build_object('id', t.id, 'name', t.name) ORDER BY t.position, t.id), '[]')
                    FROM base_table t
                   WHERE t.id IN (SELECT x.table_id FROM base_history_part x
                                   WHERE x.line_id = l.id GROUP BY x.table_id HAVING sum(x.changes) > 0)) AS tables,
                 (SELECT COALESCE(json_agg(DISTINCT f.key), '[]')
                    FROM base_history_part x JOIN base_table t ON t.id = x.table_id
                   CROSS JOIN LATERAL unnest(x.fields) f (key) WHERE x.line_id = l.id) AS "fieldKeys"
            FROM (SELECT sum(x.changes) AS changes, sum(x.created) AS created, sum(x.changed) AS changed,
                         sum(x.deleted) AS deleted, sum(x.restored) AS restored,
                         min(x.started_at) AS started_at, max(x.ended_at) AS ended_at
                    FROM base_history_part x JOIN base_table t ON t.id = x.table_id
                   WHERE x.line_id = l.id GROUP BY x.operation_id) o) n
        ORDER BY p.ended_at DESC, p.id DESC`,
      [
        baseId,
        last?.at ?? null,
        last?.id ?? null,
        filter.tableId ?? null,
        filter.accountId ?? null,
        filter.tokenId ?? null,
        filter.from ?? null,
        filter.to ?? null,
        limit + 1,
      ],
    );
    const page = rows.slice(0, limit);
    const known = await selectFields(
      client,
      baseId,
      page.flatMap(({ rest: { fieldKeys, conversion } }) => [
        ...fieldKeys,
        ...(conversion ? [conversion.fieldId] : []),
      ]),
    );
    return {
      status: "ok",
      items: page.map(({ rest: { fieldKeys, conversion }, ...line }) => {
        const field = conversion && known.get(conversion.fieldId);
        return {
          ...line,
          fields: fieldsOf(known, fieldKeys),
          conversion: field
            ? {
                fieldId: field.id,
                from: field.conversions.find(({ id }) => id === conversion.id)!
                  .type,
                to: fieldSince(field, conversion.id).type,
              }
            : null,
        };
      }),
      next: rows.length > limit ? page.at(-1)!.rest.cursor : null,
    };
  });
}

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
