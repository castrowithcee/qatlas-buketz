import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { ARCHIVED, personActor, PLACE_TABLES, UUID } from "@/lib/chat/shared";
import { CHANNEL_JSON } from "@/lib/chat/threads";
import { withActingAccount } from "@/lib/db";
import { instant, utcDate } from "@/lib/tasks/sql";
import {
  EXCERPT_LEAD,
  EXCERPT_LENGTH,
  makeExcerpt,
  matchPatterns,
} from "./excerpt";
import type { SearchCursor, SearchFilter, SearchHit } from "./index";
import { SEARCH_MAX_COUNT } from "./kinds";
import type { ParsedSearch } from "./language";

/**
 * The messages and replies of the chat as hits, with an index of their own. app.search_messages finds them in the
 * channels that the actor may read now, their contents are read under row level security. Of any other channel nothing
 * tells, neither a number nor how a filter answers, and a word that is nowhere is not corrected, because what it was
 * taken for would tell that somebody wrote it.
 */

/** Where a message stands among the hits. */
type MessageKey = Pick<SearchCursor, "at" | "id">;

/** The place before the first message, behind everything else. */
export const FIRST_MESSAGE: SearchCursor = {
  score: 0,
  at: "9999-12-31T00:00:00.000Z",
  kind: "message",
  id: "ffffffff-ffff-4fff-bfff-ffffffffffff",
  byText: false,
};

export type MessagePage = {
  items: { key: MessageKey; hit: SearchHit }[];
  hasMore: boolean;
  /** Of all, one more than SEARCH_MAX_COUNT when there are more. 0 unless asked for. */
  count: number;
  /** Only with isBrief: there are more than SEARCH_MAX_COUNT, and which are the last ones was not looked for. */
  isCut: boolean;
};

/** Whether nothing is asked for that a message does not have, such as a title or a trash. */
const fitsMessages = (filter: SearchFilter) =>
  !filter.deleted &&
  !filter.titleOnly &&
  !(filter.shared && !filter.place) &&
  [
    filter.status,
    filter.label,
    filter.agent,
    filter.pageType,
    filter.page,
    filter.ids,
  ].every((asked) => asked === undefined);

/** The last message first. */
export async function searchMessages(
  actor: Actor,
  input: {
    parsed: ParsedSearch;
    filter: SearchFilter;
    /** 0 only counts. */
    limit: number;
    after: MessageKey | null;
    counts: boolean;
    /** With counts and beside other kinds, whose search must not wait: see isCut. */
    isBrief: boolean;
  },
): Promise<MessagePage> {
  const { parsed, filter, limit, after, counts, isBrief } = input;
  if (parsed.notes.includes("no_terms") || !fitsMessages(filter)) {
    return { items: [], hasMore: false, count: 0, isCut: false };
  }
  const ids = (values: string[] | undefined) =>
    values?.filter((value) => UUID.test(value));
  // What is undefined is left out of the JSON.
  const request = JSON.stringify({
    groups: parsed.groups.length > 0 ? parsed.groups : undefined,
    workspaces: ids(filter.workspace),
    places: ids(filter.place),
    channels: ids(filter.channel),
    people: ids(filter.person),
    from: filter.from,
    until: filter.until,
    archived: filter.archived,
    counts,
    brief: isBrief || undefined,
    // One extra hit tells whether another page follows.
    limit: limit && limit + 1,
    after: after ? { at: after.at, id: after.id } : undefined,
  });
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      found: { hits: MessageKey[]; count: number; marks: string[] };
    }>("SELECT app.search_messages($1::jsonb) AS found", [request]);
    const { hits, count, marks } = rows[0]!.found;
    const keys = hits.slice(0, limit);
    return {
      items: await readHits(client, keys, matchPatterns(parsed, marks)),
      hasMore: hits.length > limit,
      count,
      isCut: isBrief && count > SEARCH_MAX_COUNT && hits.length === 0,
    };
  });
}

type Row = Pick<
  SearchHit,
  | "id"
  | "workspace"
  | "place"
  | "updatedOn"
  | "updatedAt"
  | "person"
  | "message"
> & { part: string; cutStart: boolean; cutEnd: boolean };

async function readHits(
  client: PoolClient,
  keys: MessageKey[],
  pattern: ReturnType<typeof matchPatterns>,
): Promise<MessagePage["items"]> {
  if (keys.length === 0) return [];
  const { rows } = await client.query<Row>(HITS_SQL, [
    keys.map(({ id }) => id),
    pattern?.sql ?? null,
  ]);
  const rowOf = new Map(rows.map((row) => [row.id, row]));
  return keys.flatMap((key) => {
    const row = rowOf.get(key.id);
    if (!row) return [];
    const { part, cutStart, cutEnd, ...hit } = row;
    const cut = { start: cutStart, end: cutEnd };
    return {
      key,
      hit: {
        ...hit,
        kind: "message",
        title: hit.message!.channel.name,
        titleMatches: [],
        excerpt: makeExcerpt(part, cut, pattern?.js ?? null),
        shortId: null,
        symbol: null,
        parent: null,
        path: null,
        labels: null,
        pageType: null,
        section: null,
        contentState: null,
        deletion: null,
      },
    };
  });
}

// Under the policies of the chat. $2: the pattern of a match.
const HITS_SQL = `
  SELECT m.id, json_build_object('id', w.id, 'name', w.name) AS workspace,
         CASE WHEN c.place_id IS NOT NULL THEN json_build_object('id', c.place_id,
           'kind', CASE WHEN cp.id IS NULL THEN 'teamspace' ELSE 'project' END,
           'name', COALESCE(cp.name, ct.name), 'archived', ${ARCHIVED}) END AS place,
         ${utcDate("m.created_at")} AS "updatedOn", ${instant("m.created_at")} AS "updatedAt",
         CASE WHEN m.agent_id IS NULL THEN ${personActor("m.created_by")}
              ELSE (app.chat_agent(m.agent_id, m.channel_id)::jsonb - 'agent')::json END AS person,
         json_build_object('channel', ${CHANNEL_JSON}, 'threadId', m.thread_id,
                           'sentAt', ${instant("m.created_at")}) AS message,
         substr(t.body, x.start, ${EXCERPT_LENGTH}) AS part,
         x.start > 1 AS "cutStart", length(t.body) >= x.start + ${EXCERPT_LENGTH} AS "cutEnd"
    FROM chat_message m
    JOIN chat_channel c ON c.id = m.channel_id
    JOIN workspace w ON w.id = c.workspace_id ${PLACE_TABLES}
   CROSS JOIN LATERAL (SELECT app.chat_search_text(m.body) AS body OFFSET 0) t
   CROSS JOIN LATERAL (
     SELECT greatest(1, coalesce(regexp_instr(t.body, $2::text, 1, 1, 0, 'i'), 0) - ${EXCERPT_LEAD}) AS start) x
   WHERE m.id = ANY ($1::uuid[]) AND m.body IS NOT NULL`;
