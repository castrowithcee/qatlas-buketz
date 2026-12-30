import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { isSearchable, type PeopleCursor } from "@/lib/people/rules";
import {
  holders,
  knownIn,
  seenPlaces,
  seesAddresses,
  UUID,
  writableIn,
  type Pool,
} from "@/lib/people/scopes";
import { foundSql, selectPeople, statement } from "@/lib/people/search";
import { withPlaces, type WorkspacePerson } from "@/lib/people/workspace";
import { selectOwnWorkspaces } from "./choices";
import type { SearchCount, SearchFilter } from "./index";
import { SEARCH_MAX_COUNT } from "./kinds";
import { parseSearch } from "./language";

/**
 * People as hits of the search. They are not in its index: who knows of whom is up to src/lib/people, for each workspace
 * by itself. So somebody in two of them is a hit in each, with the role, groups and places there.
 */

/** Where every single right has to be asked for, counting stops here. */
const MAX_CHECKED_COUNT = 50;

export type PersonHit = WorkspacePerson & {
  workspace: { id: string; name: string };
  /** Whether the actor manages the members of the workspace, and so finds the person in their list. */
  managed: boolean;
};
export type PersonHitCursor = PeopleCursor & { workspaceId: string };
export type PersonHits = {
  items: PersonHit[];
  /** So many of them have a name that starts with what was typed. They are the first ones. */
  named: number;
  next: PersonHitCursor | null;
  /** On all pages. Of none unless asked for. */
  count: SearchCount;
};

const NONE: PersonHits = {
  items: [],
  named: 0,
  next: null,
  count: { count: 0, more: false },
};

/** The text as the search for people takes it. Null when it says what only the search language understands. */
function namesIn(text: string): string | null {
  const { groups, notes } = parseSearch(text);
  const isPlain = groups.every(
    ([term, ...others]) =>
      others.length === 0 && term!.type === "word" && !term!.not,
  );
  return isPlain && notes.length === 0 && isSearchable(text) ? text : null;
}

/** Whether nothing is asked for that a person does not have, such as a day or a trash. */
const fitsPeople = (filter: SearchFilter) =>
  !filter.deleted &&
  !filter.archived &&
  !(filter.shared && !filter.place) &&
  [
    filter.channel,
    filter.person,
    filter.status,
    filter.label,
    filter.agent,
    filter.pageType,
    filter.page,
    filter.from,
    filter.until,
    filter.ids,
  ].every((asked) => asked === undefined);

type Input = {
  text: string;
  filter: SearchFilter;
  /** 0 only counts. */
  limit: number;
  after?: PersonHitCursor | null;
  counts: boolean;
  /** Only those to whom the actor can write a direct message, so nobody for a token. */
  writable?: boolean;
  /** Also those of whom the text is a short form of the name, see matchSql. */
  short?: boolean;
};

/** Whom the actor may know of in the workspace, with places only who has access to one of them, which it sees. */
async function poolOf(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  places: Awaited<ReturnType<typeof seenPlaces>> | null,
  arg: Parameters<typeof knownIn>[3],
  writable: boolean,
): Promise<Pool | null> {
  const here = places?.filter((place) => place.workspaceId === workspaceId);
  if (here?.length === 0) return null;
  const known = writable
    ? writableIn(actor, workspaceId, arg)
    : await knownIn(client, actor, workspaceId, arg);
  if (known && writable && (await seesAddresses(client, actor, workspaceId))) {
    known.email = "all";
  }
  if (!known || !here) return known;
  const { accounts, check } = holders(here, "project.view", arg);
  return {
    ...known,
    accounts: `(${known.accounts}) INTERSECT (${accounts})`,
    check,
  };
}

/**
 * The people in all workspaces of the actor who match the text and the filter: the best match first, without a text by
 * name. A filter that means nothing for a person finds nobody. The one for kinds is up to the caller.
 */
export async function searchPeople(
  actor: Actor,
  input: Input,
): Promise<PersonHits> {
  const { filter, limit, after, counts, writable = false } = input;
  const text = namesIn(input.text);
  if (text === null || !fitsPeople(filter)) return NONE;
  return withActingAccount(actor, async (client) => {
    const workspaces = (await selectOwnWorkspaces(client, actor)).filter(
      ({ id }) => !filter.workspace || filter.workspace.includes(id),
    );
    const places =
      filter.place &&
      (await seenPlaces(
        client,
        filter.place.filter((id) => UUID.test(id)),
      ));
    const { values, arg } = statement();
    const pools = new Map<string, Pool>();
    const parts: string[] = [];
    for (const { id } of workspaces) {
      const pool = await poolOf(
        client,
        actor,
        id,
        places ?? null,
        arg,
        writable,
      );
      if (!pool) continue;
      if (input.short) pool.short = true;
      pools.set(id, pool);
      const found = foundSql(pool, { text, nameOnly: filter.titleOnly }, arg);
      const max = pool.check ? MAX_CHECKED_COUNT : SEARCH_MAX_COUNT;
      const space = `${arg(id)}::uuid`;
      const ordered = `SELECT f.* FROM found f
        ${after ? `WHERE (f.rank, f.sort, f.id, ${space}) > (${arg(after.rank)}::integer, ${arg(after.name)}::text, ${arg(after.id)}::uuid, ${arg(after.workspaceId)}::uuid)` : ""}
        ORDER BY f.rank, f.sort, f.id`;
      // The first page and the count ask for the right of the same people, so both read them from one list.
      // OFFSET 0 keeps the order below the check, so that it stops with the last one needed. One extra row tells whether
      // another page follows.
      const isShared = counts && !after;
      const size = `${arg((isShared ? Math.max(limit, max) : limit) + 1)}::bigint`;
      const check = pool.check?.(`SELECT c.id FROM (${ordered}) c`, size);
      const all = pool.check?.("SELECT f.id FROM found f", `${max + 1}`);
      const total = isShared
        ? "(SELECT count(*)::integer FROM holding)"
        : counts
          ? `(SELECT count(*)::integer FROM (SELECT 1 FROM found o WHERE ${all ?? "true"} LIMIT ${max + 1}) c)`
          : "0";
      parts.push(
        `(WITH ${found}, holding AS MATERIALIZED (
            SELECT o.* FROM (${ordered} OFFSET 0) o WHERE ${check ?? "true"} LIMIT ${size})
          SELECT h.id, h.rank, h.sort, ${space} AS "workspaceId", ${total} AS total
            FROM holding h ORDER BY h.rank, h.sort, h.id LIMIT ${arg(limit + 1)})`,
      );
    }
    if (parts.length === 0) return NONE;
    const { rows } = await client.query<{
      id: string;
      rank: number;
      sort: string;
      workspaceId: string;
      total: number;
    }>(
      `SELECT x.* FROM (${parts.join(" UNION ALL ")}) x ORDER BY x.rank, x.sort, x.id, x."workspaceId"`,
      values,
    );

    const totals = [...new Map(rows.map((it) => [it.workspaceId, it.total]))];
    const maxOf = (id: string) =>
      pools.get(id)!.check ? MAX_CHECKED_COUNT : SEARCH_MAX_COUNT;
    const page = rows.slice(0, limit);
    const last = rows.length > limit ? page.at(-1) : undefined;
    const people = new Map<string, WorkspacePerson>();
    for (const id of new Set(page.map((row) => row.workspaceId))) {
      const ids = page.filter((row) => row.workspaceId === id);
      const own = statement();
      const shown = await selectPeople(
        client,
        actor,
        {
          workspaceIds: [id],
          accounts: `SELECT y.id FROM unnest(${own.arg(ids.map((row) => row.id))}::uuid[]) y (id)`,
          email: pools.get(id)!.email,
        },
        { byName: true, limit: ids.length },
        own,
      );
      for (const person of await withPlaces(client, id, shown.items)) {
        people.set(`${id} ${person.id}`, person);
      }
    }
    return {
      items: page.flatMap(({ id, workspaceId }) => {
        const person = people.get(`${workspaceId} ${id}`);
        return person
          ? {
              ...person,
              workspace: workspaces.find((one) => one.id === workspaceId)!,
              managed: pools.get(workspaceId)!.email === "all",
            }
          : [];
      }),
      named: page.filter(({ rank }) => rank === 0).length,
      next: last
        ? {
            rank: last.rank,
            name: last.sort,
            id: last.id,
            workspaceId: last.workspaceId,
          }
        : null,
      count: {
        count: totals.reduce(
          (sum, [id, total]) => sum + Math.min(total, maxOf(id)),
          0,
        ),
        more: totals.some(([id, total]) => total > maxOf(id)),
      },
    };
  });
}

/**
 * Those of the first people that stand before the other hits of a text: whose name starts with it, all of them when there
 * is nothing else.
 */
export const besideHits = ({ items, named }: PersonHits, others: number) =>
  others === 0 ? items : items.slice(0, named);
