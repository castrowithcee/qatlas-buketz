import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { clientHasPlacePermission } from "@/lib/permissions";
import {
  addPlaceMember,
  changePlaceMemberRole,
  findAddCandidate,
  listPlaceMembers,
  listPlaceMembersPage,
  removePlaceMember,
} from "@/lib/places";
import { UUID } from "./shared";

/** Membership of a base: that of the place (src/lib/places), for bases alone. */

export const listBaseMembers = listPlaceMembers.bind(null, "base");
export const listBaseMembersPage = listPlaceMembersPage.bind(null, "base");
export const findBaseCandidate = findAddCandidate.bind(null, "base");
export const addBaseMember = addPlaceMember.bind(null, "base");
export const changeBaseMemberRole = changePlaceMemberRole.bind(null, "base");
export const removeBaseMember = removePlaceMember.bind(null, "base");

export type BasePerson = {
  id: string;
  name: string;
  /** Sees the base, one that does not is only named by an entry. */
  member: boolean;
};

/**
 * Whom the entries of a base show, by name: everybody who sees it, and those of `named` who do not.
 * These have to be accounts that entries read by the actor name. Empty when it does not see the base.
 */
export function listBasePeople(
  actor: Actor,
  baseId: string,
  named: string[],
): Promise<BasePerson[]> {
  if (!UUID.test(baseId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasPlacePermission(client, "base", baseId, "project.view"))
    ) {
      return [];
    }
    const { rows } = await client.query<BasePerson>(
      `WITH seeing AS MATERIALIZED (SELECT app.accounts_with_permission($1, 'project.view') AS id)
       SELECT u.id, u.name, u.id IN (SELECT id FROM seeing) AS member
         FROM auth_user u
        WHERE u.id IN (SELECT id FROM seeing) OR u.id = ANY ($2::uuid[])
        ORDER BY lower(u.name), u.id`,
      [baseId, named],
    );
    return rows;
  });
}
