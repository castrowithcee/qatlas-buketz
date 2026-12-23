import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { clientHasPlacePermission } from "@/lib/permissions";
import type { Claim } from "@/lib/tasks";
import { ConversionError } from "./collab";
import { readPageContent } from "./content-read";
import type { Heading } from "./format/html";
import { UUID, type PagePlace } from "./read";

/** What the interface shows around the pages of a place. */

export type PageCreation = {
  workspaceId: string;
  /** Whether the actor may add pages. Never in an archived place. */
  canCreate: boolean;
  /** The active page types in their order. */
  types: { id: string; name: string }[];
};

/** What adding a page to the place needs; null when the actor does not see the place. */
export function getPageCreation(
  actor: Actor,
  place: PagePlace,
): Promise<PageCreation | null> {
  return withActingAccount(actor, async (client) => {
    const may = (permission: "project.view" | "project.edit") =>
      clientHasPlacePermission(client, place.kind, place.id, permission);
    if (!(await may("project.view"))) return null;
    const canEdit = await may("project.edit");
    const { rows } = await client.query<
      Omit<PageCreation, "canCreate"> & { archived: boolean }
    >(
      `SELECT pl.workspace_id AS "workspaceId",
              EXISTS (SELECT 1 FROM ${place.kind === "project" ? "project" : "teamspace"} x
                       WHERE x.id = pl.id AND x.archived_at IS NOT NULL) AS archived,
              (SELECT COALESCE(json_agg(json_build_object('id', t.id, 'name', t.name)
                                        ORDER BY t.position, t.id), '[]'::json)
                 FROM page_type t WHERE t.workspace_id = pl.workspace_id AND t.active) AS types
         FROM place pl WHERE pl.id = $1`,
      [place.id],
    );
    const { archived, ...creation } = rows[0]!;
    return { ...creation, canCreate: canEdit && !archived };
  });
}

export type PageView = {
  id: string;
  title: string;
  type: string;
  typeName: string;
  version: number;
  /** Of the content. */
  revision: number;
  /** The pages it lies under, the top one first. */
  ancestors: { id: string; title: string }[];
  lastChange: {
    /** Calendar date in the given time zone, without project.history in UTC: a chosen zone would
     * narrow down the time. */
    on: string;
    /** When and who only with project.history, null without it. */
    at: string | null;
    /** Also null when the log does not show who changed the content. */
    by: Claim["claimant"] | null;
  };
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
    // Title and type have an entry with who set them, the content the log of its changes. Where
    // the actor does not see the latest change, its checkpoint still says when it was made.
    const { rows } = await client.query<PageView>(
      `WITH RECURSIVE up AS (
         SELECT id, parent_id, title, 0 AS height FROM page WHERE id = $1
         UNION ALL
         SELECT p.id, p.parent_id, p.title, up.height + 1 FROM page p JOIN up ON p.id = up.parent_id
       )
       SELECT p.id, p.title, p.type_id AS type, t.name AS "typeName", p.version,
              h.revision,
              (SELECT COALESCE(json_agg(json_build_object('id', up.id, 'title', up.title)
                                        ORDER BY up.height DESC), '[]'::json)
                 FROM up WHERE up.height > 0) AS ancestors,
              json_build_object(
                'on', to_char(l.at AT TIME ZONE CASE WHEN x.history THEN $4 ELSE 'UTC' END,
                              'YYYY-MM-DD'),
                'at', CASE WHEN x.history
                        THEN to_char(l.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
                'by', CASE WHEN x.history AND w.known THEN json_build_object(
                        'type', CASE WHEN w.token IS NULL THEN 'account' ELSE 'agent' END,
                        -- Only the own tokens are visible.
                        'tokenName', (SELECT k.name FROM api_token k WHERE k.id = w.token),
                        'account', (SELECT json_build_object('id', u.id, 'name', u.name)
                                      FROM auth_user u WHERE u.id = w.account)) END
              ) AS "lastChange"
         FROM page p JOIN page_type t ON t.id = p.type_id
         JOIN place pl ON pl.id = p.place_id
         JOIN page_head h ON h.page_id = p.id
         LEFT JOIN page_version v ON v.page_id = p.id AND v.number = p.title_version
         LEFT JOIN page_change c ON c.page_id = p.id AND c.revision = h.revision
         LEFT JOIN page_state s ON s.page_id = p.id AND s.revision = h.state_revision
                               AND s.revision > 0
        CROSS JOIN LATERAL (SELECT COALESCE(c.created_at, s.created_at) AS content) m
        CROSS JOIN LATERAL (SELECT GREATEST(p.titled_at, m.content) AS at) l
        CROSS JOIN LATERAL (
          SELECT CASE WHEN m.content > p.titled_at THEN c.page_id IS NOT NULL ELSE true END AS known,
                 CASE WHEN m.content > p.titled_at THEN c.created_by ELSE v.created_by END AS account,
                 CASE WHEN m.content > p.titled_at THEN c.created_by_token
                      ELSE v.created_by_token END AS token) w
        CROSS JOIN LATERAL (
          SELECT p.place_id IN (SELECT app.places_with_permission('project.history')) AS history) x
        WHERE p.id = $1 AND pl.id = $2 AND pl.kind = $3`,
      [pageId, place.id, place.kind, timeZone],
    );
    return rows[0] ?? null;
  });
}

/** Where one step up and down in its level leads; without the step there is none. */
export type PageSteps = {
  /** The page it then stands behind, null for the front. */
  up?: string | null;
  down?: string;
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
      ...(before.length > 0 && { up: before[1] ?? null }),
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
export async function getPageBody(
  actor: Actor,
  pageId: string,
): Promise<PageBody | null> {
  try {
    const content = await readPageContent(actor, pageId, "html", {
      embedded: true,
    });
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
