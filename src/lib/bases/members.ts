import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { clientHasPlacePermission } from "@/lib/permissions";
import {
  addPlaceMember,
  changePlaceMemberRole,
  findAddCandidate,
  listPlaceMembersPage,
  removePlaceMember,
} from "@/lib/places";
import { UUID } from "./shared";

/** Membership of a base: that of the place (src/lib/places), for bases alone. */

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

/** Everybody who sees the base, by name. Only to tell on the server whom a name stands for: no page gets them all. */
export const listBasePeople = (actor: Actor, baseId: string) =>
  selectPeople(
    actor,
    baseId,
    `SELECT u.id, u.name, true AS member FROM auth_user u
      WHERE u.id = ANY (ARRAY(SELECT app.accounts_with_permission($1, 'project.view')))
      ORDER BY lower(u.name), u.id`,
  );

/**
 * The names of these accounts: of all in `named`, which have to be accounts that entries read by the actor name, and of
 * those in `asked` who see the base. Empty when the actor does not see it.
 */
export async function nameBasePeople(
  actor: Actor,
  baseId: string,
  named: string[],
  asked: string[] = [],
): Promise<BasePerson[]> {
  const ids = (all: string[]) => all.filter((id) => UUID.test(id));
  if (ids([...named, ...asked]).length === 0) return [];
  return selectPeople(
    actor,
    baseId,
    `SELECT x.* FROM (
       SELECT u.id, u.name, app.account_holds_where_seen(u.id, ARRAY[$1::uuid], 'project.view') AS member
         FROM auth_user u WHERE u.id = ANY ($2::uuid[] || $3::uuid[]) OFFSET 0) x
      WHERE x.member OR x.id = ANY ($2::uuid[])
      ORDER BY lower(x.name), x.id`,
    [ids(named), ids(asked)],
  );
}

function selectPeople(
  actor: Actor,
  baseId: string,
  text: string,
  values: string[][] = [],
): Promise<BasePerson[]> {
  if (!UUID.test(baseId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) =>
    (await clientHasPlacePermission(client, "base", baseId, "project.view"))
      ? (await client.query<BasePerson>(text, [baseId, ...values])).rows
      : [],
  );
}
