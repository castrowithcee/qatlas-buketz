import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { clientHasPlacePermission } from "@/lib/permissions";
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
  typeName: string;
  /** The pages it lies under, the top one first. */
  ancestors: { id: string; title: string }[];
};

/** A page with its way through the tree; null when it is none the actor sees in this place. */
export function getPageView(
  actor: Actor,
  place: PagePlace,
  pageId: string,
): Promise<PageView | null> {
  if (!UUID.test(pageId) || !UUID.test(place.id)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<PageView>(
      `WITH RECURSIVE up AS (
         SELECT id, parent_id, title, 0 AS height FROM page WHERE id = $1
         UNION ALL
         SELECT p.id, p.parent_id, p.title, up.height + 1 FROM page p JOIN up ON p.id = up.parent_id
       )
       SELECT p.id, p.title, t.name AS "typeName",
              (SELECT COALESCE(json_agg(json_build_object('id', up.id, 'title', up.title)
                                        ORDER BY up.height DESC), '[]'::json)
                 FROM up WHERE up.height > 0) AS ancestors
         FROM page p JOIN page_type t ON t.id = p.type_id
         JOIN place pl ON pl.id = p.place_id
        WHERE p.id = $1 AND pl.id = $2 AND pl.kind = $3`,
      [pageId, place.id, place.kind],
    );
    return rows[0] ?? null;
  });
}
