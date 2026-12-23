import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { LAST_CHANGED_AT, lastChangeSql, UUID, type LastChange } from "./read";

export type TeamspaceUse = {
  teamspaceId: string;
  pages: number;
  /** Of the page that was changed last. */
  lastChange: LastChange;
};

/** How much the teamspaces of a workspace hold, those with pages that the actor sees. */
export function listTeamspaceUse(
  actor: Actor,
  workspaceId: string,
): Promise<TeamspaceUse[]> {
  if (!UUID.test(workspaceId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<TeamspaceUse>(
      `SELECT u.id AS "teamspaceId", u.pages, ${lastChangeSql("'UTC'")} AS "lastChange"
         FROM (SELECT p.place_id AS id, count(*)::int AS pages,
                      (array_agg(p.id ORDER BY ${LAST_CHANGED_AT} DESC))[1] AS last
                 FROM page p JOIN teamspace ts ON ts.id = p.place_id
                WHERE ts.workspace_id = $1
                GROUP BY p.place_id) u
         JOIN page p ON p.id = u.last`,
      [workspaceId],
    );
    return rows;
  });
}
