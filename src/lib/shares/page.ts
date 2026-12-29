import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lastChangeSql } from "@/lib/pages/read";
import type { PageProtection } from "@/lib/pages/rules";
import { withSharedPages } from "./access";
import { UUID } from "./shared";

/**
 * A shared page for whoever has a share of it. A page that is not shared with the actor and one that
 * does not exist are the same.
 */

/** SQL: whether the page `id` is shared with the actor. Also for somebody who sees its place. */
export const isShared = (id: string) =>
  `${id} IN (SELECT app.shared_pages('project.view'))`;

export type SharedPage = {
  id: string;
  workspaceId: string;
  title: string;
  /** Of the title, for a change of it. See sharedTitleVersion. */
  version: number;
  /** Of the last change of title, labels or content, as calendar date in UTC. */
  updatedOn: string;
  /** Whether the share allows it, and a restriction does not keep the actor from it. A locked page is not
   * changed all the same. */
  canEdit: boolean;
  /** `restricted` also because of a page above, which is not told. */
  protection: PageProtection;
  /** The pages above it that a share reaches with their subpages, the top one first. */
  path: { id: string; title: string }[];
  /** Only told where a share reaches them. */
  hasSubpages: boolean;
};

/**
 * Another number for another title. Made of the title alone: the version of the page also counts
 * that it is moved, and both that and the number of an entry in the history tell what a share hides.
 */
export const sharedTitleVersion = (title: string): number =>
  1 +
  (createHash("sha256").update(title).digest().readUInt32BE() % 999_999_999);

const HAS_SUBPAGES = `(p.id IN (SELECT app.shared_with_subpages())
  AND EXISTS (SELECT 1 FROM page s WHERE s.parent_id = p.id AND s.deleted_at IS NULL))`;

export function getSharedPage(
  actor: Actor,
  pageId: string,
): Promise<SharedPage | null> {
  if (!UUID.test(pageId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) =>
    withSharedPages(client, async () => {
      const { rows } = await client.query<Omit<SharedPage, "version">>(
        `WITH RECURSIVE up (id, parent_id, title, height) AS (
           SELECT p.id, p.parent_id, p.title, 0 FROM page p WHERE p.id = $1
           UNION ALL
           SELECT p.id, p.parent_id, p.title, up.height + 1 FROM page p JOIN up ON p.id = up.parent_id
            WHERE p.id IN (SELECT app.shared_with_subpages())
         )
         SELECT p.id, p.workspace_id AS "workspaceId", p.title,
                ${lastChangeSql("'UTC'")} ->> 'on' AS "updatedOn",
                p.id IN (SELECT app.shared_pages('project.edit')) AND app.may_change_page(p.id) AS "canEdit",
                CASE WHEN app.restricting_page(p.id) IS NULL OR (p.protection = 'locked' AND app.may_change_page(p.id))
                     THEN p.protection ELSE 'restricted' END AS protection,
                (SELECT COALESCE(json_agg(json_build_object('id', up.id, 'title', up.title)
                                          ORDER BY up.height DESC), '[]'::json)
                   FROM up WHERE up.height > 0) AS path,
                ${HAS_SUBPAGES} AS "hasSubpages"
           FROM page p WHERE p.id = $1 AND ${isShared("p.id")}`,
        [pageId],
      );
      const [page] = rows;
      return page ? { ...page, version: sharedTitleVersion(page.title) } : null;
    }),
  );
}

/** Whether a share allows to edit the page, also while a restriction keeps the actor from it. */
export const hasEditShare = (actor: Actor, pageId: string): Promise<boolean> =>
  withActingAccount(actor, (client) =>
    withSharedPages(
      client,
      async () => (await selectSharedPlace(client, pageId))?.canEdit === true,
    ),
  );

export type SharedSubpage = { id: string; title: string; hasSubpages: boolean };
export type SharedSubpages = {
  items: SharedSubpage[];
  /** The page behind which the next part starts; null at the end. */
  next: string | null;
};

/**
 * The pages directly below a shared one in their order, as far as a share reaches them with it. None
 * where the page is shared by itself, also when there are some and when one of them is shared too.
 */
export function listSharedSubpages(
  actor: Actor,
  pageId: string,
  input: { limit: number; after: string | null },
): Promise<SharedSubpages | null> {
  if (!UUID.test(pageId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) =>
    withSharedPages(client, async () => {
      if (!(await clientHasSharedPage(client, pageId))) return null;
      const { rows } = await client.query<SharedSubpage>(
        `SELECT p.id, p.title, ${HAS_SUBPAGES} AS "hasSubpages"
           FROM page p
          WHERE p.parent_id = $1 AND p.deleted_at IS NULL
            AND $1::uuid IN (SELECT app.shared_with_subpages())
            AND ($2::uuid IS NULL OR (p.position, p.id) >
                  (SELECT a.position, a.id FROM page a WHERE a.id = $2::uuid AND a.parent_id = $1))
          ORDER BY p.position, p.id
          LIMIT $3`,
        [pageId, input.after, input.limit + 1],
      );
      const items = rows.slice(0, input.limit);
      return {
        items,
        next: rows.length > input.limit ? items.at(-1)!.id : null,
      };
    }),
  );
}

/** Inside withSharedPages. */
export const clientHasSharedPage = async (
  client: PoolClient,
  pageId: string,
): Promise<boolean> => (await selectSharedPlace(client, pageId)) !== null;

/**
 * Where a shared page lies, which never goes into an answer, and whether the actor may edit it.
 * Inside withSharedPages.
 */
export async function selectSharedPlace(
  client: PoolClient,
  pageId: string,
): Promise<{ placeId: string; workspaceId: string; canEdit: boolean } | null> {
  const { rows } = await client.query<{
    placeId: string;
    workspaceId: string;
    canEdit: boolean;
  }>(
    `SELECT p.place_id AS "placeId", p.workspace_id AS "workspaceId",
            p.id IN (SELECT app.shared_pages('project.edit')) AS "canEdit"
       FROM page p WHERE p.id = $1 AND ${isShared("p.id")}`,
    [pageId],
  );
  return rows[0] ?? null;
}
