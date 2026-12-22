import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { PlaceKind } from "@/lib/permissions";
import type { EntryActor } from "@/lib/tasks";
import {
  EXCERPT_LEAD,
  EXCERPT_LENGTH,
  findMatches,
  makeExcerpt,
  matchPatterns,
  type Excerpt,
  type TextMatch,
} from "./excerpt";
import { SEARCH_KINDS, type SearchKind } from "./kinds";
import { parseSearch, type SearchNote } from "./language";

export * from "./kinds";
export * from "./language";
export * from "./synonyms";
export type { Excerpt, TextMatch } from "./excerpt";

/**
 * The search over all workspaces of the account. app.search finds the objects and checks the rights,
 * what is shown of them is read under row level security.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** More objects of a kind than this are only "more than". The same number as in app.search. */
export const SEARCH_MAX_COUNT = 1000;

/**
 * Each filter matches any of its values, several filters all have to match. A value that does not
 * exist and one that the actor does not see both match nothing.
 */
export type SearchFilter = {
  workspace?: string[];
  /** Projects and teamspaces. */
  place?: string[];
  kind?: SearchKind[];
  /**
   * Accounts: who made it, of a file who made its current version. Matches only where the actor may
   * see that.
   */
  person?: string[];
  status?: string[];
  label?: string[];
  /** Calendar dates of the last change (YYYY-MM-DD) in UTC, including that day. */
  from?: string;
  until?: string;
  /** An object is archived if every place where the actor sees it is. */
  archived?: boolean;
  titleOnly?: boolean;
};

/** Sort key of the last hit of a page. Carries no time that the actor may not see. */
export type SearchCursor = {
  score: number;
  at: string;
  kind: string;
  id: string;
  /** Whether the number of matches in the text counts, fixed by the first page. */
  byText: boolean;
};

export type SearchHit = {
  kind: SearchKind;
  id: string;
  /** Of the object it is a part of, where it has none itself, such as a comment. */
  title: string;
  titleMatches: TextMatch[];
  /** What the object is a part of, such as the task of a comment. */
  parent: { kind: SearchKind; id: string } | null;
  workspace: { id: string; name: string };
  /** One where the actor sees the object, the one asked for if there was a filter. */
  place: { id: string; kind: PlaceKind; name: string; archived: boolean };
  /** Untrusted, from the first match on. Null without a text. */
  excerpt: Excerpt | null;
  /** Calendar date of the last change in UTC. */
  updatedOn: string;
  // Who and when only with project.history, of a comment always. Null without it.
  updatedAt: string | null;
  person: EntryActor | null;
};

export type SearchCount = {
  count: number;
  /** Whether there are more than count. */
  more: boolean;
};

export type SearchPage = {
  items: SearchHit[];
  /** Where the next page starts; null on the last page. */
  next: SearchCursor | null;
  /** Per kind, without regard to the filter for kinds. Null if not asked for. */
  counts: Record<SearchKind, SearchCount> | null;
  /** What of the text was not understood. */
  notes: SearchNote[];
};

type Found = {
  hits: {
    kind: SearchKind;
    id: string;
    place: string;
    sees: boolean;
    score: number;
    at: string;
  }[];
  counts: Partial<Record<SearchKind, number>>;
  marks: string[];
  byText: boolean;
};

type Row = Omit<SearchHit, "titleMatches" | "excerpt"> & {
  ownTitle: boolean;
  part: string;
  cutStart: boolean;
  cutEnd: boolean;
};

/**
 * What matches the text (see language.ts) and the filter, by relevance: titles before texts, and
 * among equals what changed last. Without a text everything, what changed last first.
 */
export function search(
  actor: Actor,
  input: {
    text: string;
    filter: SearchFilter;
    limit: number;
    after: SearchCursor | null;
    /** Whether to count the matches per kind. The same on every page, so the first is enough. */
    counts: boolean;
  },
): Promise<SearchPage> {
  const parsed = parseSearch(input.text);
  const { filter } = input;
  const ids = (values: string[] | undefined) =>
    values?.filter((value) => UUID.test(value));
  // What is undefined is left out of the JSON.
  const request = JSON.stringify({
    groups: parsed.groups.length > 0 ? parsed.groups : undefined,
    titleOnly: filter.titleOnly,
    workspaces: ids(filter.workspace),
    places: ids(filter.place),
    kinds: filter.kind,
    people: ids(filter.person),
    statuses: ids(filter.status),
    labels: ids(filter.label),
    from: filter.from,
    until: filter.until,
    archived: filter.archived,
    counts: input.counts,
    // One extra hit tells whether another page follows.
    limit: input.limit + 1,
    after: input.after ?? undefined,
  });
  return withActingAccount(actor, async (client) => {
    const found = parsed.notes.includes("no_terms")
      ? { hits: [], counts: {}, marks: [], byText: false }
      : (
          await client.query<{ found: Found }>(
            "SELECT app.search($1::jsonb) AS found",
            [request],
          )
        ).rows[0]!.found;
    const hits = found.hits.slice(0, input.limit);
    const last = hits.at(-1);
    const pattern = matchPatterns(parsed, found.marks);
    const rows =
      hits.length === 0
        ? []
        : (
            await client.query<Row>(CONTENT_SQL, [
              JSON.stringify(hits),
              pattern?.sql ?? null,
            ])
          ).rows;
    return {
      items: rows.map(
        ({ ownTitle, part, cutStart, cutEnd, ...hit }): SearchHit => ({
          ...hit,
          titleMatches: ownTitle
            ? findMatches(hit.title, pattern?.js ?? null)
            : [],
          excerpt: makeExcerpt(
            part,
            { start: cutStart, end: cutEnd },
            pattern?.js ?? null,
          ),
        }),
      ),
      next:
        found.hits.length > input.limit && last
          ? {
              score: last.score,
              at: last.at,
              kind: last.kind,
              id: last.id,
              byText: found.byText,
            }
          : null,
      counts: input.counts
        ? (Object.fromEntries(
            SEARCH_KINDS.map((kind) => {
              const count = found.counts[kind] ?? 0;
              return [
                kind,
                {
                  count: Math.min(count, SEARCH_MAX_COUNT),
                  more: count > SEARCH_MAX_COUNT,
                },
              ];
            }),
          ) as Record<SearchKind, SearchCount>)
        : null,
      notes: parsed.notes,
    };
  });
}

const CONTENT_SQL = `
  SELECT e.kind, e.object_id AS id, CASE WHEN e.title <> '' THEN e.title ELSE o.title END AS title,
         e.title <> '' AS "ownTitle",
         CASE WHEN e.parent_id IS NOT NULL
              THEN json_build_object('kind', e.parent_kind, 'id', e.parent_id) END AS parent,
         json_build_object('id', w.id, 'name', w.name) AS workspace,
         json_build_object('id', p.id, 'kind', p.kind, 'name', pe.title, 'archived', pe.archived) AS place,
         to_char(e.changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "updatedOn",
         CASE WHEN h.sees THEN to_char(e.changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END
           AS "updatedAt",
         CASE WHEN h.sees AND (e.kind = 'comment' OR num_nonnulls(e.person_id, e.token_name) > 0)
              THEN json_build_object(
                     'type', CASE WHEN e.token_name IS NULL THEN 'account' ELSE 'agent' END,
                     'tokenName', e.token_name,
                     'account', (SELECT json_build_object('id', u.id, 'name', u.name)
                                   FROM auth_user u WHERE u.id = e.person_id)) END AS person,
         x.part, x.start > 1 AS "cutStart", length(e.body) >= x.start + ${EXCERPT_LENGTH} AS "cutEnd"
    FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS a (hit, n)
   CROSS JOIN LATERAL jsonb_to_record(a.hit) AS h (kind text, id uuid, place uuid, sees boolean)
    JOIN search_entry e ON e.kind = h.kind AND e.object_id = h.id
    JOIN workspace w ON w.id = e.workspace_id
    JOIN place p ON p.id = h.place
    JOIN search_entry pe ON pe.kind = p.kind AND pe.object_id = p.id
    LEFT JOIN search_entry o ON o.kind = e.parent_kind AND o.object_id = e.parent_id
   CROSS JOIN LATERAL (
     SELECT s.start, substr(e.body, s.start, ${EXCERPT_LENGTH}) AS part
       FROM (SELECT greatest(1, coalesce(regexp_instr(e.body, $2::text, 1, 1, 0, 'i'), 0) - ${EXCERPT_LEAD})
                    AS start OFFSET 0) s) x
   ORDER BY a.n`;
