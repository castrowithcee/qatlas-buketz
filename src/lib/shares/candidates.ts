import type { Actor } from "@/lib/auth/actor";
import { normalizeEmail } from "@/lib/auth/email";
import { withActingAccount } from "@/lib/db";
import { EXTERNAL_SQL } from "@/lib/places";
import { selectManagedPage, type ManageRefusal } from "./shared";
import { takesGroups } from "./manage";

/** Whom a page can be shared with. Writes nothing, and needs what sharing needs. */

export type ShareCandidate = {
  accountId: string;
  name: string;
  /** Guest of the workspace. Display only. */
  external: boolean;
  /** Sees the page in its place already. */
  seesPlace: boolean;
};
export type FindShareCandidateResult =
  | { status: "ok"; candidate: ShareCandidate }
  | ManageRefusal
  | {
      status:
        | "invalid_email"
        | "own_account"
        | "already_shared"
        /** Only an invitation leads there, see invitePerson. */
        | "not_workspace_member";
    };

/**
 * The member of the workspace with an address, or behind an id that a search has found. One from outside is checked first,
 * see checkPeople.
 */
export function findShareCandidate(
  actor: Actor,
  pageId: string,
  who: string | { accountId: string },
): Promise<FindShareCandidateResult> {
  const accountId = typeof who === "string" ? null : who.accountId;
  const email = typeof who === "string" ? normalizeEmail(who) : null;
  return withActingAccount<FindShareCandidateResult>(actor, async (client) => {
    const page = await selectManagedPage(client, actor, pageId);
    if (page.status !== "ok") return page;
    if (!email && !accountId) return { status: "invalid_email" };
    const { rows } = await client.query<ShareCandidate & { already: boolean }>(
      `SELECT u.id AS "accountId", u.name, ${EXTERNAL_SQL} AS external,
              u.id IN (SELECT app.accounts_with_permission($2, 'project.view')) AS "seesPlace",
              EXISTS (SELECT 1 FROM page_share s WHERE s.page_id = $3 AND s.user_id = u.id) AS already
         FROM workspace_member wm JOIN auth_user u ON u.id = wm.user_id
        WHERE wm.workspace_id = $1 AND (u.email = $4 OR u.id = $5::uuid)`,
      [page.workspaceId, page.placeId, page.id, email, accountId],
    );
    if (!rows[0]) return { status: "not_workspace_member" };
    const { already, ...candidate } = rows[0];
    if (candidate.accountId === actor.accountId) {
      return { status: "own_account" };
    }
    return already ? { status: "already_shared" } : { status: "ok", candidate };
  });
}

export type ShareGroupCandidate = {
  id: string;
  name: string;
  memberCount: number;
  externalCount: number;
};

/**
 * The groups the actor sees that have no share of the page yet, by name; none in a personal area.
 * Null when the actor may not share the page.
 */
export function listShareGroupCandidates(
  actor: Actor,
  pageId: string,
): Promise<ShareGroupCandidate[] | null> {
  return withActingAccount(actor, async (client) => {
    const page = await selectManagedPage(client, actor, pageId);
    if (page.status !== "ok") return null;
    if (!(await takesGroups(client, page.placeId))) return [];
    const { rows } = await client.query<ShareGroupCandidate>(
      `SELECT g.id, g.name, c.members AS "memberCount", c.external AS "externalCount"
         FROM account_group g
        CROSS JOIN LATERAL (
          SELECT count(*)::integer AS members,
                 (count(*) FILTER (WHERE ${EXTERNAL_SQL}))::integer AS external
            FROM account_group_member gm
            JOIN workspace_member wm ON wm.workspace_id = gm.workspace_id AND wm.user_id = gm.user_id
           WHERE gm.group_id = g.id) c
        WHERE g.workspace_id = $1
          AND NOT EXISTS (SELECT 1 FROM page_share s WHERE s.page_id = $2 AND s.group_id = g.id)
        ORDER BY lower(g.name), g.id`,
      [page.workspaceId, page.id],
    );
    return rows;
  });
}
