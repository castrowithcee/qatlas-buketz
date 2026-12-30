import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { normalizeEmail } from "@/lib/auth/email";
import { listRecentChatPeople } from "@/lib/chat/direct";
import { withActingAccount } from "@/lib/db";
import { EXTERNAL_SQL } from "@/lib/places/roles";
import { matchSql, NO_MATCH, plainName } from "./match";
import {
  isSearchable,
  NO_PEOPLE,
  PEOPLE_PLACES_MAX,
  RECENT_PEOPLE_MAX,
  searchWords,
  type FoundPerson,
  type PeopleCursor,
  type PeoplePage,
  type PeopleScope,
} from "./rules";
import { resolveScope, UUID, type Arg, type Pool } from "./scopes";

/**
 * Finding people by what somebody types: the start of a word before its middle, a name before what stands
 * beside it. Without a text the account itself comes first, then those chosen last, then everybody by name.
 */

export type PeopleQuery = {
  text?: string;
  /** Those the actor chose last, the latest first. Counts only who can be chosen here. */
  recent?: string[];
  limit: number;
  after?: PeopleCursor | null;
};
type Order = {
  /** By name alone, whatever is typed and whoever asks. */
  byName?: true;
  /** Nothing is compared but the name. */
  nameOnly?: boolean;
  /** Only these, also locked ones. */
  only?: string[];
  /** Comes first without a text, before those chosen last. */
  me?: string;
};

/** The rank of everybody who is neither the account itself nor chosen last, and of all in an order by name. */
export const BY_NAME = 100;

/** The address that the text is, where one that was typed whole finds its account. */
const typedAddress = ({ email }: Pool, text = "") =>
  email === "typed" ? normalizeEmail(text) : null;

/** The statement and its values, which grow with every parameter. */
export function statement(): { values: unknown[]; arg: Arg } {
  const values: unknown[] = [];
  return { values, arg: (value) => `$${values.push(value)}` };
}

/**
 * The body of a WITH whose table "found" has everybody of the pool who matches: id, name, email, and rank and
 * sort for the order, before the id.
 */
export function foundSql(
  pool: Pool,
  {
    text = "",
    recent = [],
    byName,
    nameOnly,
    only,
    me,
  }: Pick<PeopleQuery, "text" | "recent"> & Order,
  arg: Arg,
): string {
  const typed = typedAddress(pool, text);
  const words = typed ? [] : searchWords(text);
  const first = me
    ? `CASE WHEN u.id = ${arg(me)}::uuid THEN 0
            ELSE COALESCE(array_position(${arg(recent)}::uuid[], u.id), ${BY_NAME}) END`
    : `${BY_NAME}`;
  const rank = byName ? `${BY_NAME}` : `COALESCE(m.rank, ${first})`;
  const conditions = [
    `m.rank IS DISTINCT FROM ${NO_MATCH}`,
    ...(pool.withAgents ? [] : ["NOT u.is_agent"]),
    ...(pool.withLocked || only ? [] : ["u.locked_at IS NULL"]),
    ...(typed ? [`u.email = ${arg(typed)}`] : []),
    ...(only ? [`u.id = ANY (${arg(only)}::uuid[])`] : []),
  ];
  const beside =
    words.length > 0 && !nameOnly
      ? `concat_ws(' ', gr.names, ${pool.email === "all" ? "u.email" : "NULL"})`
      : "NULL";
  return `pool AS MATERIALIZED (SELECT DISTINCT x.id FROM (${pool.accounts}) x),
     grouped AS MATERIALIZED (
       SELECT gm.user_id, string_agg(g.name, ' ') AS names
         FROM account_group g JOIN account_group_member gm ON gm.group_id = g.id
        WHERE g.workspace_id = ANY (${arg(words.length > 0 ? pool.workspaceIds : [])}::uuid[])
        GROUP BY gm.user_id),
     found AS MATERIALIZED (
       SELECT u.id, u.name, u.email, ${plainName("u.name")} AS sort,
              ${rank} AS rank
         FROM pool p
         JOIN auth_user u ON u.id = p.id
         LEFT JOIN grouped gr ON gr.user_id = u.id
        CROSS JOIN ${matchSql(arg(words), "u.name", beside, pool.short)} m
        WHERE ${conditions.join(" AND ")})`;
}

/** The rows of "found" after the cursor, in their order. */
export const afterSql = (after: PeopleCursor | null | undefined, arg: Arg) =>
  `SELECT f.* FROM found f
    ${after ? `WHERE (f.rank, f.sort, f.id) > (${arg(after.rank)}::integer, ${arg(after.name)}::text, ${arg(after.id)}::uuid)` : ""}
    ORDER BY f.rank, f.sort, f.id`;

/** Of the account and the workspaces, both SQL expressions: the groups that the actor sees, as JSON. */
export const groupsSql = (account: string, workspaceIds: string) =>
  `(SELECT COALESCE(json_agg(json_build_object('id', g.id, 'name', g.name) ORDER BY lower(g.name), g.id), '[]'::json)
      FROM account_group_member gm JOIN account_group g ON g.id = gm.group_id
     WHERE gm.user_id = ${account} AND g.workspace_id = ANY (${workspaceIds}))`;

/** One page of the pool. The values are those the pool was made with. */
export async function selectPeople(
  client: PoolClient,
  actor: Actor,
  pool: Pool,
  { limit, after, ...query }: PeopleQuery & Order,
  { values, arg }: ReturnType<typeof statement>,
): Promise<PeoplePage> {
  const showsEmail =
    pool.email === "all" || typedAddress(pool, query.text) !== null;
  // PostgreSQL refuses a parameter that the statement does not use.
  const me = query.byName ? undefined : actor.accountId;
  const found = foundSql(pool, { ...query, me }, arg);
  const workspaces = `${arg(pool.workspaceIds)}::uuid[]`;
  const ordered = afterSql(after, arg);
  // OFFSET 0 keeps the order below the check, so that it stops with the last one needed. One extra row
  // tells whether another page follows.
  const size = `${arg(limit + 1)}::bigint`;
  const check = pool.check?.(`SELECT c.id FROM (${ordered}) c`, size);
  const { rows } = await client.query<
    FoundPerson & { rank: number; sort: string }
  >(
    `WITH ${found}
     SELECT s.id, s.name, CASE WHEN ${showsEmail} THEN s.email END AS email,
            ${groupsSql("s.id", workspaces)} AS groups,
            COALESCE((SELECT bool_and(${EXTERNAL_SQL}) FROM workspace_member wm
                       WHERE wm.user_id = s.id AND wm.workspace_id = ANY (${workspaces})), false) AS external,
            s.rank, s.sort
       FROM (SELECT o.* FROM (${ordered} OFFSET 0) o
              WHERE ${check ?? "true"}
              LIMIT ${size}) s
      ORDER BY s.rank, s.sort, s.id`,
    values,
  );
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  return {
    items: rows
      .slice(0, limit)
      .map(({ id, name, email, groups, external }) => ({
        id,
        name,
        email,
        groups,
        external,
      })),
    next: last ? { rank: last.rank, name: last.sort, id: last.id } : null,
  };
}

/** Whoever can be chosen in the scope and matches, the best first. Null when the actor may not choose there. */
export async function findPeople(
  actor: Actor,
  scope: PeopleScope,
  { recent = [], ...query }: PeopleQuery & Pick<Order, "byName">,
): Promise<PeoplePage | null> {
  const isOwnOrder =
    scope.kind === "chat_direct" && !query.text?.trim() && !query.after;
  const last = isOwnOrder
    ? (
        await listRecentChatPeople(actor, scope.workspaceId, RECENT_PEOPLE_MAX)
      ).map(({ id }) => id)
    : recent.filter((id) => UUID.test(id)).slice(0, RECENT_PEOPLE_MAX);
  const page = await inScope(actor, scope, { ...query, recent: last });
  return page && isOwnOrder ? { ...page, recent: last } : page;
}

/**
 * Of these ids those that belong to the scope, by name, also when their account is locked and so cannot be
 * chosen any more. For ids that come from outside, such as those of a filter in the address.
 */
export async function checkPeople(
  actor: Actor,
  scope: PeopleScope,
  ids: string[],
): Promise<FoundPerson[]> {
  const only = [...new Set(ids)].filter((id) => UUID.test(id));
  if (only.length === 0) return [];
  const page = await inScope(actor, scope, {
    byName: true,
    only,
    limit: only.length,
  });
  return page?.items ?? [];
}

function inScope(
  actor: Actor,
  scope: PeopleScope,
  query: PeopleQuery & Order,
): Promise<PeoplePage | null> {
  if (
    "at" in scope &&
    "placeIds" in scope.at &&
    scope.at.placeIds.length > PEOPLE_PLACES_MAX
  ) {
    return Promise.resolve(null);
  }
  return withActingAccount(actor, async (client) => {
    const parts = statement();
    const pool = await resolveScope(client, actor, scope, parts.arg);
    if (!pool) return null;
    return isSearchable(query.text ?? "")
      ? selectPeople(client, actor, pool, query, parts)
      : NO_PEOPLE;
  });
}

/**
 * The people behind these ids, by name, whether they can still be chosen or not: also those who were locked, left the
 * workspace or lost the place. The ids have to come from what the actor reads, as it shows them anyway.
 * Never pass on those of a request, see checkPeople.
 */
export function getPeople(
  actor: Actor,
  workspaceId: string,
  ids: string[],
): Promise<FoundPerson[]> {
  const known = [...new Set(ids)].filter((id) => UUID.test(id));
  if (known.length === 0 || !UUID.test(workspaceId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ allowed: boolean }>(
      "SELECT app.is_workspace_member($1) AS allowed",
      [workspaceId],
    );
    if (!rows[0]!.allowed) return [];
    const parts = statement();
    const pool: Pool = {
      workspaceIds: [workspaceId],
      accounts: `SELECT x.id FROM unnest(${parts.arg(known)}::uuid[]) x (id)`,
      email: "none",
      withLocked: true,
      withAgents: true,
    };
    const { items } = await selectPeople(
      client,
      actor,
      pool,
      { byName: true, limit: known.length },
      parts,
    );
    return items;
  });
}
