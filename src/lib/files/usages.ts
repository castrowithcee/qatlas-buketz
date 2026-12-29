import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { PlaceKind } from "@/lib/permissions";
import { pageSymbol, pageSymbolSql } from "@/lib/symbols/read";
import type { PageSymbol } from "@/lib/symbols/rules";
import { shortIdSql } from "@/lib/tasks/short-id";

/**
 * Where a file is used: the tasks it is attached to, the entries of bases that have it attached or in a
 * field, the pages that show it and the boards that show it or link to it. Row level security shows those
 * the actor sees; of the others it learns the number, without what lies in personal areas.
 * A usage gives no access.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FileUsage = {
  kind: "board" | "entry" | "page" | "task";
  id: string;
  /** Of an entry the value of its first field, empty without one. */
  title: string;
  /** Of a task alone. */
  shortId: string | null;
  /** Of a page or board. Not part of the API. */
  symbol: PageSymbol | null;
  /** Where it lies; of a task the project of the attachment. */
  placeKind: PlaceKind;
  placeId: string;
  placeName: string;
  /** Of an entry alone. */
  tableId: string | null;
};
export type FileUsageCursor = Pick<FileUsage, "kind" | "id">;
export type FileUsagePage = {
  items: FileUsage[];
  /** Only on the first page: counting them takes as long as there are usages. */
  hidden?: number;
  next: FileUsageCursor | null;
};

/** By kind and id, so that a page of the list reads no more than it shows. Null when the file is not seen. */
export function listFileUsages(
  actor: Actor,
  fileId: string,
  { limit, after }: { limit: number; after: FileUsageCursor | null },
): Promise<FileUsagePage | null> {
  if (!UUID.test(fileId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const file = await client.query("SELECT 1 FROM file WHERE id = $1", [
      fileId,
    ]);
    if (!file.rowCount) return null;
    // One extra row tells whether another page follows.
    const { rows } = await client.query<FileUsage>(
      `SELECT x.*, CASE WHEN x.kind = 'task' THEN ${shortIdSql("x.id")} END AS "shortId" FROM (
         (SELECT 'board' AS kind, b.id, b.name AS title, ${pageSymbolSql("b.id")} AS symbol,
                 pl.kind AS "placeKind", b.place_id AS "placeId",
                 COALESCE(pr.name, ts.name, app.personal_name(b.place_id)) AS "placeName",
                 NULL::uuid AS "tableId"
            FROM (SELECT DISTINCT board_id FROM board_file_usage
                   WHERE file_id = $1
                     AND ($2::text IS NULL OR ($2 = 'board' AND board_id > $3::uuid))
                   ORDER BY board_id LIMIT $4) u
            JOIN board b ON b.id = u.board_id AND b.deleted_at IS NULL
            JOIN place pl ON pl.id = b.place_id
            LEFT JOIN project pr ON pr.id = b.place_id
            LEFT JOIN teamspace ts ON ts.id = b.place_id)
         UNION ALL
         (SELECT 'entry', e.id,
                 COALESCE((SELECT app.base_entry_name(n.id, n.type, e.doc, n.conversion_id, e.converted) #>> '{}' FROM base_field n
                            WHERE n.table_id = e.table_id ORDER BY n.position, n.id LIMIT 1), ''),
                 NULL, 'base', e.base_id, b.name, e.table_id
            FROM (SELECT DISTINCT entry_id FROM base_entry_file
                   WHERE file_id = $1
                     AND ($2::text IS NULL OR $2 = 'board' OR ($2 = 'entry' AND entry_id > $3::uuid))
                   ORDER BY entry_id LIMIT $4) u
            JOIN base_entry e ON e.id = u.entry_id
            JOIN base b ON b.id = e.base_id)
         UNION ALL
         (SELECT 'page', p.id, p.title, ${pageSymbolSql("p.id")},
                 pl.kind AS "placeKind", p.place_id AS "placeId",
                 COALESCE(pr.name, ts.name, app.personal_name(p.place_id)) AS "placeName", NULL
            FROM (SELECT DISTINCT page_id FROM page_file_usage
                   WHERE file_id = $1
                     AND ($2::text IS NULL OR $2 IN ('board', 'entry') OR ($2 = 'page' AND page_id > $3::uuid))
                   ORDER BY page_id LIMIT $4) u
            JOIN page p ON p.id = u.page_id AND p.deleted_at IS NULL
            JOIN place pl ON pl.id = p.place_id
            LEFT JOIN project pr ON pr.id = p.place_id
            LEFT JOIN teamspace ts ON ts.id = p.place_id)
         UNION ALL
         (SELECT 'task', t.id, t.title, NULL, 'project', a.project_id, pr.name, NULL
            FROM task_attachment a
            JOIN task t ON t.id = a.task_id AND t.deleted_at IS NULL
            JOIN project pr ON pr.id = a.project_id
           WHERE a.file_id = $1
             AND ($2::text IS NULL OR $2 <> 'task' OR a.task_id > $3::uuid)
           ORDER BY a.task_id LIMIT $4)
       ) x
       ORDER BY kind, id LIMIT $4`,
      [fileId, after?.kind ?? null, after?.id ?? null, limit + 1],
    );
    const items = rows
      .slice(0, limit)
      .map((row) => ({ ...row, symbol: pageSymbol(row.symbol) }));
    const last = items.at(-1);
    const next =
      last && rows.length > limit ? { kind: last.kind, id: last.id } : null;
    if (after) return { items, next };
    const hidden = await client.query<{ count: number }>(
      "SELECT app.count_hidden_file_usages($1) AS count",
      [fileId],
    );
    return { items, next, hidden: hidden.rows[0]!.count };
  });
}

/**
 * Whether each file is used by a task, an entry or by a page or board other than the given ones, also by what
 * the actor does not see and what is in the trash. Files the actor does not see are not in the
 * answer. Only for operations of the server: the answer about hidden places must not reach a client
 * as such.
 */
export function filesUsedOutside(
  actor: Actor,
  fileIds: readonly string[],
  pageIds: readonly string[],
): Promise<Map<string, boolean>> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ id: string; used: boolean }>(
      "SELECT file_id AS id, used FROM app.files_used_outside($1, $2)",
      [
        fileIds.filter((id) => UUID.test(id)),
        pageIds.filter((id) => UUID.test(id)),
      ],
    );
    return new Map(rows.map(({ id, used }) => [id, used]));
  });
}
