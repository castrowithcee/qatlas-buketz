import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  clientHasPlacePermission,
  type ContentPlaceKind,
} from "@/lib/permissions";

/**
 * The pages of a place, a project or a teamspace, as a tree. Reading needs project.view, writing
 * project.edit. Who worked when and the earlier versions need project.history.
 */

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PagePlace = { kind: ContentPlaceKind; id: string };

export type Page = {
  id: string;
  /** Of the two only the one of the kind of place the page lies in is set. */
  projectId: string | null;
  teamspaceId: string | null;
  /** Null for a top page of its place. */
  parentId: string | null;
  title: string;
  type: string;
  version: number;
  /** Of the content. It changes without a new version, and the other way round. */
  revision: number;
  hasChildren: boolean;
  /** Calendar date of the current version in UTC. */
  updatedOn: string;
  /** Calendar date of the creation in UTC. */
  createdOn: string;
  // Who worked when is only shown with project.history, null without it.
  createdBy: string | null;
  createdByToken: string | null;
  createdAt: string | null;
  updatedBy: string | null;
  updatedByToken: string | null;
  updatedAt: string | null;
};
export type PageField = keyof Page;

const instant = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const forHistory = (value: string) =>
  `CASE WHEN p.place_id IN (SELECT app.places_with_permission('project.history')) THEN ${value} END`;

const FIELD_SQL: Record<PageField, string> = {
  id: "p.id",
  projectId: "CASE WHEN pl.kind = 'project' THEN p.place_id END",
  teamspaceId: "CASE WHEN pl.kind = 'teamspace' THEN p.place_id END",
  parentId: "p.parent_id",
  title: "p.title",
  type: "p.type_id",
  version: "p.version",
  revision: "(SELECT h.revision FROM page_head h WHERE h.page_id = p.id)",
  hasChildren: "EXISTS (SELECT 1 FROM page c WHERE c.parent_id = p.id)",
  updatedOn: "to_char(p.titled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')",
  createdOn: "to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')",
  createdBy: forHistory("p.created_by"),
  createdByToken: forHistory("p.created_by_token"),
  createdAt: forHistory(instant("p.created_at")),
  updatedBy: forHistory("v.created_by"),
  updatedByToken: forHistory("v.created_by_token"),
  updatedAt: forHistory(instant("p.titled_at")),
};
export const PAGE_FIELDS = Object.keys(FIELD_SQL) as PageField[];

const columns = (fields: readonly PageField[]) =>
  fields.map((field) => `${FIELD_SQL[field]} AS "${field}"`).join(", ");
// Only who may see the history sees that entry.
const TABLES = `page p JOIN place pl ON pl.id = p.place_id
  LEFT JOIN page_version v ON v.page_id = p.id AND v.number = p.title_version`;

export async function selectPage(
  client: PoolClient,
  pageId: string,
  fields: readonly PageField[],
): Promise<Partial<Page> | null> {
  const result = await client.query<Partial<Page>>(
    `SELECT ${columns(fields)} FROM ${TABLES} WHERE p.id = $1`,
    [pageId],
  );
  return result.rows[0] ?? null;
}

/** The named fields of a page; null when the actor does not see its place. */
export function getPage(
  actor: Actor,
  pageId: string,
  fields: readonly PageField[] = PAGE_FIELDS,
): Promise<Partial<Page> | null> {
  if (!UUID.test(pageId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) =>
    selectPage(client, pageId, fields),
  );
}

/** Sort key of the last entry of a part of a level. */
export type PageCursor = { position: string; id: string };

export type ListPagesResult =
  | {
      status: "ok";
      items: Partial<Page>[];
      /** Where the next part starts; null at the end. */
      next: PageCursor | null;
    }
  /** The parent is none the actor sees in this place. */
  | { status: "not_found" }
  | { status: "unknown_parent" };

/** One level of the tree of a place, in its order: the top pages or the children of one. */
export function listPages(
  actor: Actor,
  place: PagePlace,
  input: {
    parentId?: string | null;
    /** Only pages of one of these types. */
    types?: string[];
    limit: number;
    after: PageCursor | null;
    fields: readonly PageField[];
  },
): Promise<ListPagesResult> {
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasPlacePermission(
        client,
        place.kind,
        place.id,
        "project.view",
      ))
    ) {
      return { status: "not_found" as const };
    }
    const parentId = input.parentId ?? null;
    if (parentId !== null && !(await isPageOf(client, place.id, parentId))) {
      return { status: "unknown_parent" as const };
    }
    // Two conditions, so that each uses its partial index.
    const level =
      parentId === null
        ? "p.place_id = $1 AND p.parent_id IS NULL"
        : "p.parent_id = $1";
    // One extra row tells whether another part follows.
    const result = await client.query<{
      id: string;
      key: string;
      json: Partial<Page>;
    }>(
      `SELECT p.id, p.position::text AS key,
              (SELECT row_to_json(f) FROM (SELECT ${columns(input.fields)}) f) AS json
         FROM ${TABLES}
        WHERE ${level}
          AND ($2::uuid[] IS NULL OR p.type_id = ANY ($2::uuid[]))
          AND ($3::numeric IS NULL OR (p.position, p.id) > ($3::numeric, $4::uuid))
        ORDER BY p.position, p.id
        LIMIT $5`,
      [
        parentId ?? place.id,
        input.types ?? null,
        input.after?.position ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const items = result.rows.slice(0, input.limit);
    const last = items.at(-1);
    return {
      status: "ok" as const,
      items: items.map(({ json }) => json),
      next:
        last && result.rows.length > input.limit
          ? { position: last.key, id: last.id }
          : null,
    };
  });
}

/** Whether the id names a page of the place that the actor sees. */
export async function isPageOf(
  client: PoolClient,
  placeId: string,
  pageId: string,
): Promise<boolean> {
  if (!UUID.test(pageId)) return false;
  const result = await client.query(
    "SELECT 1 FROM page WHERE id = $1 AND place_id = $2",
    [pageId, placeId],
  );
  return result.rows.length === 1;
}
