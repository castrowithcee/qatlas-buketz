import type { Actor } from "@/lib/auth/actor";
import type { Color } from "@/lib/catalogs/rules";
import { withActingAccount } from "@/lib/db";
import {
  clientHasPlacePermission,
  type ProjectPermission,
} from "@/lib/permissions";
import { selectSymbolsOf } from "@/lib/symbols/read";
import type { PageSymbol } from "@/lib/symbols/rules";
import { ConversionError } from "./collab";
import { readPageContent } from "./content-read";
import type { Heading } from "./format/html";
import { pageTypesSql, typeSql } from "./page-types";
import {
  lastChangeSql,
  PAGE_LABEL_IDS,
  PROTECTION,
  UUID,
  type LastChange,
  type PagePlace,
} from "./read";
import type { PageProtection } from "./rules";

/** What the interface shows around the pages of a place. */

export type PageCreation = {
  workspaceId: string;
  /** Whether the actor may add pages. Never in an archived place. */
  canCreate: boolean;
  isArchived: boolean;
  /** Whether the actor manages the place and so may share single pages of it. */
  canShare: boolean;
  /** The active labels in their order. */
  labels: { id: string; name: string; color: Color }[];
  /** Deprecated, see page-types.ts: the active ones in their order. */
  types: { id: string; name: string }[];
};

/** What adding a page to the place needs; null when the actor does not see the place. */
export function getPageCreation(
  actor: Actor,
  place: PagePlace,
): Promise<PageCreation | null> {
  return withActingAccount(actor, async (client) => {
    const may = (permission: ProjectPermission) =>
      clientHasPlacePermission(client, place.kind, place.id, permission);
    if (!(await may("project.view"))) return null;
    const canEdit = await may("project.edit");
    const canShare = await may("project.manage");
    const { rows } = await client.query<
      Omit<PageCreation, "canCreate" | "canShare" | "isArchived"> & {
        archived: boolean;
      }
    >(
      `SELECT pl.workspace_id AS "workspaceId",
              EXISTS (SELECT 1 FROM project x WHERE x.id = pl.id AND x.archived_at IS NOT NULL)
                OR EXISTS (SELECT 1 FROM teamspace x WHERE x.id = pl.id AND x.archived_at IS NOT NULL) AS archived,
              (SELECT COALESCE(json_agg(json_build_object('id', l.id, 'name', l.name, 'color', l.color)
                                        ORDER BY l.position, l.id), '[]'::json)
                 FROM label l WHERE l.workspace_id = pl.workspace_id AND l.active) AS labels,
              (SELECT COALESCE(json_agg(json_build_object('id', t.id, 'name', t.name)
                                        ORDER BY t.position, t.id), '[]'::json)
                 FROM ${pageTypesSql("pl.workspace_id")} t WHERE t.active) AS types
         FROM place pl WHERE pl.id = $1`,
      [place.id],
    );
    const { archived, ...creation } = rows[0]!;
    return {
      ...creation,
      canCreate: canEdit && !archived,
      canShare,
      isArchived: archived,
    };
  });
}

export type PageView = {
  id: string;
  title: string;
  /** In the order of the catalog, inactive ones too. */
  labels: { id: string; name: string; color: Color; active: boolean }[];
  /** Deprecated, see page-types.ts. */
  type: string | null;
  typeName: string | null;
  protection: PageProtection;
  /** Whether no restriction, also of a page above, keeps the actor from changing it. Says nothing of its rights. */
  mayChange: boolean;
  /** The same for a new page below it. */
  mayAddBelow: boolean;
  /** The same for moving it to another place, which besides takes managing this one. */
  mayLeave: boolean;
  version: number;
  /** Of the content. */
  revision: number;
  hasChildren: boolean;
  symbol: PageSymbol | null;
  /** The pages it lies under, the top one first. */
  ancestors: { id: string; title: string; symbol: PageSymbol | null }[];
  lastChange: LastChange;
  /** Whether there is a history for the actor, also where who made the last change stays hidden. */
  seesHistory: boolean;
};

/** A page with its way through the tree; null when it is none the actor sees in this place. */
export function getPageView(
  actor: Actor,
  place: PagePlace,
  pageId: string,
  timeZone = "UTC",
): Promise<PageView | null> {
  if (!UUID.test(pageId) || !UUID.test(place.id)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<PageView>(
      `WITH RECURSIVE up AS (
         SELECT id, parent_id, title, 0 AS height FROM page WHERE id = $1
         UNION ALL
         SELECT p.id, p.parent_id, p.title, up.height + 1 FROM page p JOIN up ON p.id = up.parent_id
       )
       SELECT p.id, p.title,
              (SELECT COALESCE(json_agg(json_build_object('id', l.id, 'name', l.name, 'color', l.color, 'active', l.active)
                                        ORDER BY l.position, l.id), '[]'::json)
                 FROM page_label x JOIN label l ON l.id = x.label_id WHERE x.page_id = p.id) AS labels,
              ${typeSql("p.workspace_id", PAGE_LABEL_IDS)} AS type,
              ${typeSql("p.workspace_id", PAGE_LABEL_IDS, "name")} AS "typeName", ${PROTECTION} AS protection, p.version,
              app.may_change_page(p.id) AS "mayChange", app.may_add_below_page(p.id) AS "mayAddBelow",
              app.restricting_page(p.id) IS NULL OR app.has_place_permission(p.place_id, 'project.manage') AS "mayLeave",
              h.revision,
              EXISTS (SELECT 1 FROM page c WHERE c.parent_id = p.id AND c.deleted_at IS NULL) AS "hasChildren",
              (SELECT COALESCE(json_agg(json_build_object('id', up.id, 'title', up.title)
                                        ORDER BY up.height DESC), '[]'::json)
                 FROM up WHERE up.height > 0) AS ancestors,
              ${lastChangeSql("$4")} AS "lastChange",
              p.place_id IN (SELECT app.places_with_permission('project.history')) AS "seesHistory"
         FROM page p JOIN place pl ON pl.id = p.place_id
         JOIN page_head h ON h.page_id = p.id
        WHERE p.id = $1 AND pl.id = $2 AND pl.kind = $3`,
      [pageId, place.id, place.kind, timeZone],
    );
    const page = rows[0];
    if (!page) return null;
    const symbolOf = await selectSymbolsOf(client, [
      page.id,
      ...page.ancestors.map(({ id }) => id),
    ]);
    return {
      ...page,
      symbol: symbolOf(page.id),
      ancestors: page.ancestors.map((one) => ({
        ...one,
        symbol: symbolOf(one.id),
      })),
    };
  });
}

/** Where one step up and down in its level leads; without the step there is none. */
export type PageSteps = {
  /** The page it then stands behind, null for the front. */
  up?: string | null;
  down?: string;
  /** The page before it, below which it can go. */
  previous?: string;
};

/** The steps of a page that lies below the parent; null: at the top of the place. */
export function getPageSteps(
  actor: Actor,
  place: PagePlace,
  pageId: string,
  parentId: string | null,
): Promise<PageSteps> {
  return withActingAccount(actor, async (client) => {
    // Two conditions, so that each uses its partial index.
    const level =
      parentId === null
        ? "s.place_id = $2 AND s.parent_id IS NULL"
        : "s.parent_id = $2";
    const { rows } = await client.query<{ before: string[]; next: string }>(
      `SELECT ARRAY(SELECT s.id FROM page s
                     WHERE ${level} AND (s.position, s.id) < (p.position, p.id)
                     ORDER BY s.position DESC, s.id DESC LIMIT 2)::text[] AS before,
              (SELECT s.id FROM page s
                WHERE ${level} AND (s.position, s.id) > (p.position, p.id)
                ORDER BY s.position, s.id LIMIT 1) AS next
         FROM page p WHERE p.id = $1`,
      [pageId, parentId ?? place.id],
    );
    const { before, next } = rows[0] ?? { before: [], next: null };
    return {
      ...(before.length > 0 && {
        up: before[1] ?? null,
        previous: before[0],
      }),
      ...(next && { down: next }),
    };
  });
}

export type PageBody =
  /** Checked HTML, empty for a page without content. */
  | { status: "ok"; html: string; headings: Heading[] }
  /** There is no time to convert it just now. */
  | { status: "busy" };

/** The content as a page of the interface shows it; null when the actor does not see the page. */
export const getPageBody = (
  actor: Actor,
  pageId: string,
): Promise<PageBody | null> =>
  toPageBody(
    readPageContent(actor, pageId, "html", { embedded: true, live: true }),
  );

/** From embedded HTML. */
export async function toPageBody(
  reading: Promise<{ body: Uint8Array; headings?: Heading[] } | null>,
): Promise<PageBody | null> {
  try {
    const content = await reading;
    if (!content) return null;
    const html = new TextDecoder().decode(content.body);
    return {
      status: "ok",
      html: html.replace(/<p[^<>]*><\/p>/g, "") ? html : "",
      headings: content.headings!,
    };
  } catch (error) {
    if (error instanceof ConversionError) return { status: "busy" };
    throw error;
  }
}
