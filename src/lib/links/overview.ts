import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { boardPicturePath } from "@/lib/auth/routes";
import type { Color, StatusCategory } from "@/lib/catalogs";
import { withActingAccount } from "@/lib/db";
import type { PagePlace } from "@/lib/pages";
import { selectSymbolsOf } from "@/lib/symbols/read";
import type { PageSymbol } from "@/lib/symbols/rules";
import type { LinkKind } from "./address";
import { headingAbove } from "./derive";
import { selectLinks, seesObject, type Link } from "./read";

/** The links of an object as the interface shows them: one entry per other object. */

export type TaskStatus = {
  id: string;
  name: string;
  category: StatusCategory;
  color: Color;
};

/** Where a text names one of the two: the page or description, and the heading above the mention. */
export type TextPlace = { in: "own" | "other"; heading: string | null };

export type LinkEntry = {
  kind: LinkKind;
  id: string;
  title: string;
  /** Of a task. */
  shortId: string | null;
  /** Of a page or board. */
  symbol: PageSymbol | null;
  /** Linked by hand, the only links that can be removed. */
  manual: boolean;
  /** Null when no text names it. */
  named: TextPlace | null;
  /** Of a page or board. */
  place: { kind: PagePlace["kind"]; id: string; name: string } | null;
  /** Of a board: the address of its picture as it is now. */
  picture: string | null;
  /** Of an entry of a base: where it is. */
  table: { id: string; baseId: string } | null;
  /** Of a task: a project the actor sees it in. */
  projectId: string | null;
  status: TaskStatus | null;
};

export type LinkOverview = {
  entries: LinkEntry[];
  /** Links whose other end the actor does not see. */
  hidden: number;
  /** Whether there are more links than were read. */
  more: boolean;
  /** Whether the actor may edit the object itself. */
  editable: boolean;
  /** All statuses of the workspace, for the signs of those of the tasks. */
  statuses: (TaskStatus & { active: boolean; listId: string })[];
};

/** As many links as one object shows. */
export const OVERVIEW_LIMIT = 200;

const EDITABLE_SQL: Record<LinkKind, string> = {
  page: `SELECT app.has_place_permission(place_id, 'project.edit') AS editable
           FROM page WHERE id = $1`,
  task: "SELECT app.has_task_permission($1, 'project.edit') AS editable",
  project: "SELECT app.has_place_permission($1, 'project.edit') AS editable",
  teamspace: "SELECT app.has_place_permission($1, 'project.edit') AS editable",
  board: `SELECT app.has_place_permission(place_id, 'project.edit') AS editable
            FROM board WHERE id = $1`,
  base_entry: `SELECT app.has_place_permission(base_id, 'project.edit') AS editable
                 FROM base_entry WHERE id = $1`,
};

/** Null when the actor does not see the object. `only`: the kinds whose links count, by default all. */
export function getLinkOverview(
  actor: Actor,
  kind: LinkKind,
  id: string,
  only?: readonly LinkKind[],
): Promise<LinkOverview | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await seesObject(client, kind, id))) return null;
    const own = id.toLowerCase();
    const list = await selectLinks(client, kind, own, {
      limit: OVERVIEW_LIMIT,
      after: null,
    });
    const links = list.items.filter(
      (link) => !only || only.includes(link.kind),
    );
    const idsOf = (of: LinkKind) => [
      ...new Set(links.filter((l) => l.kind === of).map((l) => l.id)),
    ];

    const contents = [...idsOf("page"), ...idsOf("board")];
    const pages = await client.query<{
      id: string;
      placeId: string;
      placeKind: PagePlace["kind"];
      placeName: string;
      state: string | null;
    }>(
      `SELECT p.id, p.place_id AS "placeId", pl.kind AS "placeKind", p.state,
              COALESCE(pr.name, ts.name, app.personal_name(p.place_id), '') AS "placeName"
         FROM (SELECT id, place_id, NULL AS state FROM page
               UNION ALL
               SELECT b.id, b.place_id, h.revision || '-' || b.version
                 FROM board b JOIN board_head h ON h.board_id = b.id) p
         JOIN place pl ON pl.id = p.place_id
         LEFT JOIN project pr ON pr.id = p.place_id
         LEFT JOIN teamspace ts ON ts.id = p.place_id
        WHERE p.id = ANY ($1::uuid[])`,
      [contents],
    );
    const symbolOf = await selectSymbolsOf(client, contents);
    const tasks = await client.query<
      TaskStatus & { taskId: string; projectId: string | null }
    >(
      `SELECT t.id AS "taskId", s.id, s.name, s.category, s.color,
              (SELECT tp.project_id FROM task_project tp JOIN project p ON p.id = tp.project_id
                WHERE tp.task_id = t.id ORDER BY lower(p.name), p.id LIMIT 1) AS "projectId"
         FROM task t JOIN task_status s ON s.id = t.status_id WHERE t.id = ANY ($1::uuid[])`,
      [idsOf("task")],
    );
    const tables = await client.query<{
      entryId: string;
      id: string;
      baseId: string;
    }>(
      `SELECT id AS "entryId", table_id AS id, base_id AS "baseId" FROM base_entry WHERE id = ANY ($1::uuid[])`,
      [idsOf("base_entry")],
    );
    const statuses =
      tasks.rows.length === 0
        ? []
        : (
            await client.query<LinkOverview["statuses"][number]>(
              `SELECT id, name, category, color, active, list_id AS "listId" FROM task_status
                WHERE workspace_id = (SELECT workspace_id FROM task WHERE id = $1)
                ORDER BY position, id`,
              [tasks.rows[0]!.taskId],
            )
          ).rows;
    const places = await textPlaces(client, kind, own, links);
    const editable = await client.query<{ editable: boolean }>(
      EDITABLE_SQL[kind],
      [own],
    );

    const entries = new Map<string, LinkEntry>();
    for (const link of links) {
      const key = `${link.kind} ${link.id}`;
      let entry = entries.get(key);
      if (!entry) {
        const page = pages.rows.find((row) => row.id === link.id);
        const task = tasks.rows.find((row) => row.taskId === link.id);
        const table = tables.rows.find((row) => row.entryId === link.id);
        entry = {
          kind: link.kind,
          id: link.id,
          title: link.title,
          shortId: link.shortId,
          symbol: symbolOf(link.id),
          manual: false,
          named: null,
          place: page
            ? { kind: page.placeKind, id: page.placeId, name: page.placeName }
            : null,
          picture: page?.state ? boardPicturePath(link.id, page.state) : null,
          table: table ? { id: table.id, baseId: table.baseId } : null,
          projectId: task?.projectId ?? null,
          status: task
            ? {
                id: task.id,
                name: task.name,
                category: task.category,
                color: task.color,
              }
            : null,
        };
        entries.set(key, entry);
      }
      if (link.origin === "manual") {
        entry.manual = true;
      } else {
        const side = link.direction === "incoming" ? "other" : "own";
        // The text of the other one leads further than the own one.
        if (entry.named?.in !== "other") {
          entry.named = {
            in: side,
            heading: places.get(`${side} ${link.id}`) ?? null,
          };
        }
      }
    }
    return {
      entries: [...entries.values()].sort((a, b) =>
        a.title.localeCompare(b.title, "de"),
      ),
      hidden: list.hidden,
      more: list.next !== null,
      editable: editable.rows[0]?.editable ?? false,
      statuses,
    };
  });
}

/**
 * The headings above the mentions in pages, by side and other object. Descriptions have no blocks,
 * so a mention there has none.
 */
async function textPlaces(
  client: PoolClient,
  kind: LinkKind,
  id: string,
  links: Link[],
): Promise<Map<string, string>> {
  const named = links.filter((link) => link.origin === "text");
  const result = new Map<string, string>();
  if (named.length === 0) return result;
  const others = named.map((link) => link.id);
  const { rows } = await client.query<{
    side: "own" | "other";
    pageId: string;
    block: string;
    other: string;
  }>(
    `SELECT 'own' AS side, page_id AS "pageId", block_id AS block,
            COALESCE(target_page_id, target_task_id, target_project_id, target_board_id) AS other
       FROM page_reference
      WHERE $1 = 'page' AND page_id = $2
        AND COALESCE(target_page_id, target_task_id, target_project_id, target_board_id) = ANY ($3::uuid[])
     UNION ALL
     SELECT 'other', page_id, block_id, page_id FROM page_reference
      WHERE page_id = ANY ($3::uuid[])
        AND COALESCE(target_page_id, target_task_id, target_project_id, target_board_id) = $2`,
    [kind, id, others],
  );
  const contents = new Map<string, unknown[]>();
  const found = await client.query<{
    pageId: string;
    content: { content?: unknown[] } | null;
  }>(
    `SELECT page_id AS "pageId", content FROM page_content WHERE page_id = ANY ($1::uuid[])`,
    [[...new Set(rows.map((row) => row.pageId))]],
  );
  for (const row of found.rows) {
    contents.set(row.pageId, row.content?.content ?? []);
  }
  for (const row of rows) {
    const key = `${row.side} ${row.other}`;
    const heading = headingAbove(contents.get(row.pageId) ?? [], row.block);
    if (heading && !result.has(key)) result.set(key, heading);
  }
  return result;
}
