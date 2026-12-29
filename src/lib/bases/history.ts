import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { BaseFieldType } from "@/lib/fields/value";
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
import { UUID } from "./shared";

/**
 * The history of the entries of a base: what everybody did to them. The database writes it with every change, see
 * app.keep_base_history. It joins what one operation did to an entry to one change, and operations of the same actor
 * to one line. Reading needs project.history in the base. For the changes on a line see history-changes.ts, for
 * taking it back history-undo.ts.
 */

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

export type BaseHistoryFilter = {
  tableId?: string;
  /** What this account did in person. */
  accountId?: string;
  /** Stands for its agent, with all tokens of that. */
  tokenId?: string;
  /** ISO 8601, with something in between. to does not belong to it. */
  from?: string;
  to?: string;
};

export type ListBaseHistoryResult =
  | { status: "ok"; items: BaseHistoryLine[]; next: string | null }
  | { status: "invalid_cursor" }
  | Denied;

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
              AND ($6::uuid IS NULL OR (l.created_by, l.token_name) IN (
                    SELECT x.created_by, x.token_name FROM base_history_line x
                     WHERE x.base_id = $1 AND x.created_by_token = $6::uuid))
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
