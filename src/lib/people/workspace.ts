import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { TeamPlaceKind } from "@/lib/permissions";
import { isSearchable, type FoundPerson, type PeopleCursor } from "./rules";
import { knownIn } from "./scopes";
import { selectPeople, statement, type PeopleQuery } from "./search";

/** People as something to find, not to choose from. */

/** How many common places a hit names. */
const PLACES_SHOWN = 5;

export type CommonPlace = {
  id: string;
  kind: TeamPlaceKind;
  name: string;
  archived: boolean;
};
export type WorkspacePerson = FoundPerson & {
  /** Name of the role in the workspace. Null for an own role of the workspace that the actor may not see. */
  role: string | null;
  /** The first ones that both see, by name and archived ones last. Never a personal area or what is in one. */
  places: CommonPlace[];
  /** How many there are in all. */
  placeCount: number;
};

/**
 * The people of a workspace that the actor may know of: a member finds everybody in it, a guest only who
 * shares a place with it, and so does a token that is restricted to places. Without locked accounts. Null
 * when the actor is not in the workspace.
 */
export function findWorkspacePeople(
  actor: Actor,
  workspaceId: string,
  query: PeopleQuery,
): Promise<{ items: WorkspacePerson[]; next: PeopleCursor | null } | null> {
  return withActingAccount(actor, async (client) => {
    const parts = statement();
    const pool = await knownIn(client, actor, workspaceId, parts.arg);
    if (!pool) return null;
    if (!isSearchable(query.text ?? "")) return { items: [], next: null };
    const { items, next } = await selectPeople(
      client,
      actor,
      pool,
      query,
      parts,
    );
    return { items: await withPlaces(client, workspaceId, items), next };
  });
}

/** The name of one of them, null for whoever the list of findWorkspacePeople would not have. */
export async function knownPersonName(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  accountId: string,
): Promise<string | null> {
  const parts = statement();
  const pool = await knownIn(client, actor, workspaceId, parts.arg);
  if (!pool) return null;
  const one = `SELECT y.id FROM (${pool.accounts}) y WHERE y.id = ${parts.arg(accountId)}::uuid`;
  const { items } = await selectPeople(
    client,
    actor,
    { ...pool, accounts: one },
    { byName: true, limit: 1 },
    parts,
  );
  return items[0]?.name ?? null;
}

/** Adds the role and the common places, for people who are in the workspace. */
export async function withPlaces(
  client: PoolClient,
  workspaceId: string,
  people: FoundPerson[],
): Promise<WorkspacePerson[]> {
  const { rows } = await client.query<
    Pick<WorkspacePerson, "id" | "role" | "places" | "placeCount">
  >(
    `WITH named AS MATERIALIZED (
              SELECT c.*, row_number() OVER (PARTITION BY c.account_id
                                             ORDER BY c.archived, lower(c.name), c.place_id) AS nth
                FROM app.common_places($2::uuid[], $1) c)
       SELECT wm.user_id AS id, r.name AS role,
              (SELECT count(*)::integer FROM named n WHERE n.account_id = wm.user_id) AS "placeCount",
              (SELECT COALESCE(json_agg(json_build_object(
                        'id', n.place_id, 'kind', n.kind, 'name', n.name, 'archived', n.archived)
                        ORDER BY n.nth), '[]'::json)
                 FROM named n WHERE n.account_id = wm.user_id AND n.nth <= ${PLACES_SHOWN}) AS places
         FROM workspace_member wm LEFT JOIN role r ON r.id = wm.role_id
        WHERE wm.workspace_id = $1 AND wm.user_id = ANY ($2::uuid[])`,
    [workspaceId, people.map(({ id }) => id)],
  );
  const more = new Map(rows.map((row) => [row.id, row]));
  return people.map((person) => ({ ...person, ...more.get(person.id)! }));
}
