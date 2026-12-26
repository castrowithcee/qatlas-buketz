import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { withSharedPages } from "./access";
import { UUID } from "./shared";

/** A page that is shared with the actor. Neither its place nor anything around it. */
export type SharedWithMe = {
  id: string;
  title: string;
  canEdit: boolean;
};

/** Sort key of the last entry of a page: lower-cased title, then id. */
export type SharedWithMeCursor = { title: string; id: string };

export type SharedWithMePage = {
  items: SharedWithMe[];
  /** Where the next page starts; null on the last page. */
  next: SharedWithMeCursor | null;
};

/**
 * The pages of a workspace that are shared with the actor, of its own or through a group, by title.
 * Not those it finds in a place anyway, and not the ones that are reached only below another one.
 * Null when the workspace does not exist for the actor. Empty for a token restricted to places.
 */
export function listSharedWithMe(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: SharedWithMeCursor | null },
): Promise<SharedWithMePage | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const member = await client.query<{ member: boolean }>(
      "SELECT app.is_workspace_member($1) AS member",
      [workspaceId],
    );
    if (!member.rows[0]!.member) return null;
    // One extra row tells whether another page follows.
    const { rows } = await withSharedPages(client, () =>
      client.query<SharedWithMe & { sortTitle: string }>(
        `SELECT p.id, p.title, lower(p.title) AS "sortTitle",
                p.id IN (SELECT app.shared_pages('project.edit')) AND app.may_change_page(p.id) AS "canEdit"
           FROM page p
          WHERE p.workspace_id = $1 AND p.id IN (SELECT app.pages_shared_with_me())
            AND ($2::text IS NULL OR (lower(p.title), p.id) > ($2::text, $3::uuid))
          ORDER BY lower(p.title), p.id
          LIMIT $4`,
        [
          workspaceId,
          input.after?.title ?? null,
          input.after?.id ?? null,
          input.limit + 1,
        ],
      ),
    );
    const items = rows.slice(0, input.limit);
    const last = items.at(-1);
    return {
      items: items.map(({ id, title, canEdit }) => ({ id, title, canEdit })),
      next:
        last && rows.length > input.limit
          ? { title: last.sortTitle, id: last.id }
          : null,
    };
  });
}
