import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import type { ChatThread } from "@/lib/chat";
import { withActingAccount } from "@/lib/db";
import type { PlaceKind } from "@/lib/permissions";
import { withSharedPages } from "@/lib/shares/access";
import { selectSymbolsOf } from "@/lib/symbols/read";
import type { PageSymbol } from "@/lib/symbols/rules";
import {
  ACTING_AGENT_SQL,
  entryActor,
  parseShortId,
  selectByShortId,
  selectShortIds,
  withTrash,
  type EntryActor,
  type ImportedAuthor,
} from "@/lib/tasks";
import {
  instant,
  restorableDay,
  restorableUntil,
  utcDate,
} from "@/lib/tasks/sql";
import {
  EXCERPT_LEAD,
  EXCERPT_LENGTH,
  findMatches,
  makeExcerpt,
  matchPatterns,
  type Excerpt,
  type TextMatch,
} from "./excerpt";
import { SEARCH_KINDS, SEARCH_MAX_COUNT, type SearchKind } from "./kinds";
import { searchedTypes, typeSql } from "@/lib/pages/page-types";
import { parseSearch, type ParsedSearch, type SearchNote } from "./language";
import { FIRST_MESSAGE, searchMessages, type MessagePage } from "./messages";
import { placeNameSql } from "./place-name";

export * from "./choices";
export * from "./kinds";
export * from "./language";
export * from "./people";
export * from "./synonyms";
export type { Excerpt, TextMatch } from "./excerpt";

/**
 * The search over all workspaces of the account. app.search finds the objects and checks the rights,
 * what is shown of them is read under row level security. What is in the trash has an index and a
 * way of its own, app.search_trash, and is only for those who may edit where it was. A deleted place
 * is only for those who may restore it, and what is in it for nobody. Messages of the chat have both of their own as
 * well, see messages.ts.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Each filter matches any of its values, several filters all have to match. A value that does not
 * exist and one that the actor does not see both match nothing.
 */
export type SearchFilter = {
  /**
   * What is in the trash instead of everything else, the last deleted first. person, from and until
   * then ask who deleted it and when.
   */
  deleted?: boolean;
  workspace?: string[];
  /** Places of every kind. */
  place?: string[];
  /** Only messages of these channels and direct conversations. */
  channel?: string[];
  /**
   * The pages that are shared with the actor and that it finds in no place. true: they count like one
   * of `place`. false: without them. Otherwise they are there unless places are asked for. No filter
   * that would tell of their place, their type or the pages above matches them.
   */
  shared?: boolean;
  kind?: SearchKind[];
  /**
   * Accounts: who made it, of a file who made its current version, of a page who changed it last.
   * Matches only where the actor may see that.
   */
  person?: string[];
  status?: string[];
  /** Tasks and pages with one of these labels. */
  label?: string[];
  /** Only tasks for one of these agents, "me" for the one that acts, which a session has none of. */
  agent?: string[];
  /** Deprecated, use label. Only pages of these types. */
  pageType?: string[];
  /** Only these pages and all pages below them. */
  page?: string[];
  /** Calendar dates of the last change (YYYY-MM-DD) in UTC, including that day. */
  from?: string;
  until?: string;
  /** An object is archived if every place where the actor sees it is, a message with its channel. */
  archived?: boolean;
  titleOnly?: boolean;
  /** Only these objects. */
  ids?: string[];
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

/** What the trash knows of a deleted object. */
export type Deletion = {
  /** Null without project.history, like deletedBy. */
  deletedAt: string | null;
  /** Calendar date in UTC. */
  deletedOn: string;
  deletedBy: EntryActor | null;
  /** Null while nothing ends it, as is daysLeft. Without project.history only its day, at 00:00 UTC. */
  restorableUntil: string | null;
  /** Rounded up, so 1 on the last day. */
  daysLeft: number | null;
  /** Number of objects below that come back with it, hidden ones included. */
  below: number;
  /** The one whose deletion took this one along. Null when the actor may not restore that one. */
  deletedWith: string | null;
  /** Where it was and the actor sees it. Of a place itself nothing. */
  places: { id: string; kind: PlaceKind; name: string }[];
  hiddenPlaces: number;
  version: number;
};

export type SearchHit = {
  kind: SearchKind;
  id: string;
  /** Of a task, and of the task of a comment. Null for other kinds. */
  shortId: string | null;
  /** Of the object it is a part of, where it has none itself, such as a comment. Of a message its channel. */
  title: string;
  titleMatches: TextMatch[];
  /** What stands beside its name. Null without a symbol, for a kind without one and in the trash. */
  symbol: PageSymbol | null;
  /** What the object is a part of, such as the task of a comment or the table of an entry. */
  parent: { kind: SearchKind; id: string } | null;
  /**
   * What it lies in within its place: of a page the pages above it, from the top one on, of an entry or
   * a field of a base its table. Null for other kinds, for a page in the trash and without a place.
   */
  path: { id: string; title: string }[] | null;
  /** Of a page with a place, otherwise null. */
  labels: { id: string; name: string }[] | null;
  /** Deprecated, use labels. */
  pageType: { id: string; name: string } | null;
  workspace: { id: string; name: string };
  /**
   * One where the actor sees the object, the one asked for if there was a filter. Null for a page that
   * is only shared with the actor, which learns of nothing around it, and for a message unless its channel is that of a
   * place.
   */
  place: {
    id: string;
    kind: PlaceKind;
    name: string;
    archived: boolean;
  } | null;
  /** Untrusted, from the first match on. Null without a text. */
  excerpt: Excerpt | null;
  /**
   * The section that holds the excerpt: of a page the heading with its text, of a file its page,
   * slide or sheet (page:3, slide:2, sheet:1), of an entry the field with its name of now or its
   * description (description). Null before the first one and when the text itself
   * has no match.
   */
  section: { id: string; text: string } | null;
  /** Of a file: whether the text of its current version is still being read. Null for other kinds. */
  contentState: "pending" | "read" | "unreadable" | null;
  /** Calendar date of the last change in UTC, for a deleted object of its deletion. */
  updatedOn: string;
  // Who and when only with project.history, of a comment always. Null without it.
  updatedAt: string | null;
  person: EntryActor | ImportedAuthor | null;
  /** Null for everything that is not in the trash. */
  deletion: Deletion | null;
  /** Where a message stands. Null for other kinds. */
  message: {
    channel: ChatThread["channel"];
    /** The message that it replies to. */
    threadId: string | null;
    sentAt: string;
  } | null;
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
  /** With what CONTENT_SQL or TRASH_SQL take from it as well. */
  hits: {
    kind: SearchKind;
    id: string;
    /** Null for a page that is only shared. */
    place: string | null;
    score: number;
    at: string;
  }[];
  counts: Partial<Record<SearchKind, number>>;
  marks: string[];
  byText: boolean;
};

type Row = Omit<
  SearchHit,
  "shortId" | "titleMatches" | "symbol" | "excerpt" | "deletion" | "message"
> & {
  deletion?: Deletion;
  ownTitle: boolean;
  part: string;
  cutStart: boolean;
  cutEnd: boolean;
};

/** app.search and app.search_trash. A list that is left out asks for nothing, an empty one finds nothing. */
async function ask(
  client: PoolClient,
  filter: SearchFilter,
  input: {
    groups: ParsedSearch["groups"];
    counts: boolean;
    limit: number;
    after?: SearchCursor | null;
  },
): Promise<Found> {
  const ids = (values: string[] | undefined) =>
    values?.filter((value) => UUID.test(value));
  const types =
    filter.pageType && (await searchedTypes(client, ids(filter.pageType)!));
  // What is undefined is left out of the JSON.
  const request = JSON.stringify({
    groups: input.groups.length > 0 ? input.groups : undefined,
    titleOnly: filter.titleOnly,
    workspaces: ids(filter.workspace),
    places: ids(filter.place ?? (filter.shared ? [] : undefined)),
    shared: filter.shared,
    kinds: filter.kind,
    people: ids(filter.person),
    statuses: ids(filter.status),
    labels: ids(filter.label),
    pages: ids(filter.page),
    from: filter.from,
    until: filter.until,
    archived: filter.archived,
    ...types,
    ids: ids(filter.ids),
    counts: input.counts,
    limit: input.limit,
    after: input.after ?? undefined,
  });
  const { rows } = await client.query<{ found: Found }>(
    `SELECT app.${filter.deleted ? "search_trash" : "search"}($1::jsonb) AS found`,
    [request],
  );
  return rows[0]!.found;
}

/**
 * The ids of the tasks of these agents that the actor sees. The index knows no agents, so the search takes them as
 * its filter for ids, which also leaves out every other kind.
 * shortcut: all of them go into the query; once an agent has some ten thousand tasks, give the index the agent.
 */
async function findByAgent(
  client: PoolClient,
  { agent = [], deleted, ids }: SearchFilter,
): Promise<string[]> {
  const select = async () => {
    const { rows } = await client.query<{ id: string }>(
      `SELECT t.id FROM task t
        WHERE t.agent_id = ANY ($1::uuid[])
           OR ($2 AND t.agent_id = ${ACTING_AGENT_SQL})`,
      [agent.filter((id) => UUID.test(id)), agent.includes("me")],
    );
    return rows.map(({ id }) => id);
  };
  const found = deleted ? await withTrash(client, select) : await select();
  return ids ? found.filter((id) => ids.includes(id)) : found;
}

/** The score of a hit by its short id, which stands before all others. No text gives as much. */
const BY_SHORT_ID = 2_147_483_647;

/**
 * The tasks that the text is a short id of and that pass the filters, whatever kinds these ask for. The index of the
 * search knows no short ids, because who sees one depends on the project.
 */
async function findByShortId(
  client: PoolClient,
  text: string,
  projectId: string | undefined,
  filter: SearchFilter,
): Promise<Found["hits"]> {
  if (!parseShortId(text)) return [];
  const { deleted } = filter;
  const select = () => selectByShortId(client, [text], { projectId, deleted });
  const found = deleted ? await withTrash(client, select) : await select();
  const ids = found
    .get(text)
    ?.map(({ taskId }) => taskId)
    .filter((id) => !filter.ids || filter.ids.includes(id));
  if (!ids) return [];
  const { hits } = await ask(
    client,
    { ...filter, kind: ["task"], ids },
    { groups: [], counts: false, limit: ids.length },
  );
  return hits.map((hit) => ({ ...hit, score: BY_SHORT_ID }));
}

/** Whether a hit by its short id is still to come after the cursor. */
const isAhead = (
  { at, id }: Found["hits"][number],
  after: SearchCursor | null,
) =>
  !after ||
  (after.score === BY_SHORT_ID &&
    (at < after.at || (at === after.at && id < after.id)));

type SearchInput = {
  text: string;
  /**
   * Where a number alone is a short id, as in the only place that the filter asks for. Leaves out nothing.
   */
  projectId?: string;
  filter: SearchFilter;
  limit: number;
  after: SearchCursor | null;
  /** Whether to count the matches per kind. The same on every page, so the first is enough. */
  counts: boolean;
};

const NO_OBJECTS: SearchPage = {
  items: [],
  next: null,
  counts: null,
  notes: [],
};

/**
 * What matches the text (see language.ts) and the filter, by relevance: the task whose short id the text is, then
 * titles before texts, and among equals what changed last. Without a text everything, what changed last first. Messages
 * come behind everything else, so that they push nothing aside, and the last one first.
 */
export async function search(
  actor: Actor,
  input: SearchInput,
): Promise<SearchPage> {
  const { text, filter, limit, after, counts } = input;
  const parsed = parseSearch(text);
  const isInMessages = after?.kind === "message";
  const wantsMessages = !filter.kind || filter.kind.includes("message");
  const isOnlyMessages =
    isInMessages ||
    filter.channel !== undefined ||
    (wantsMessages && filter.kind?.length === 1);
  const readMessages = (limit: number, counts: boolean, isBrief: boolean) =>
    searchMessages(actor, {
      parsed,
      filter,
      limit,
      after: isInMessages ? after : null,
      counts,
      isBrief,
    });
  // At the same time, so that nobody waits longer for everything else.
  const [objects, early] = await Promise.all([
    isInMessages || filter.channel ? NO_OBJECTS : searchObjects(actor, input),
    counts || isOnlyMessages
      ? readMessages(wantsMessages ? limit : 0, counts, !isOnlyMessages)
      : null,
  ]);
  const room = limit - objects.items.length;
  const messages: MessagePage | null =
    objects.next || !wantsMessages
      ? null
      : early && !early.isCut
        ? early
        : await readMessages(Math.max(room, 1), false, false);
  const shown = messages?.items.slice(0, room) ?? [];
  const last = shown.at(-1);
  const hasMore =
    messages !== null && (messages.hasMore || messages.items.length > room);
  return {
    items: [...objects.items, ...shown.map(({ hit }) => hit)],
    next:
      objects.next ??
      (hasMore ? { ...FIRST_MESSAGE, ...(last && last.key) } : null),
    counts: counts
      ? {
          ...(objects.counts ?? noCounts()),
          message: countOf(early!.count),
        }
      : null,
    notes: parsed.notes,
  };
}

const countOf = (count: number): SearchCount => ({
  count: Math.min(count, SEARCH_MAX_COUNT),
  more: count > SEARCH_MAX_COUNT,
});
const countsOf = (counts: Found["counts"]) =>
  Object.fromEntries(
    SEARCH_KINDS.map((kind) => [kind, countOf(counts[kind] ?? 0)]),
  ) as Record<SearchKind, SearchCount>;
const noCounts = () => countsOf({});

/** Everything but messages. */
function searchObjects(actor: Actor, input: SearchInput): Promise<SearchPage> {
  const parsed = parseSearch(input.text);
  const { limit, after, counts } = input;
  const { groups } = parsed;
  return withActingAccount(actor, async (client) => {
    const filter = input.filter.agent
      ? { ...input.filter, ids: await findByAgent(client, input.filter) }
      : input.filter;
    const named = await findByShortId(
      client,
      input.text,
      filter.place?.length === 1 ? filter.place[0] : input.projectId,
      filter,
    );
    const ids = named.map(({ id }) => id);
    const found = parsed.notes.includes("no_terms")
      ? { hits: [], counts: {}, marks: [], byText: false }
      : await ask(client, filter, {
          groups,
          counts,
          // One extra hit tells whether another page follows. Those by their short id are taken out below.
          limit: limit + 1 + ids.length,
          after: after?.score === BY_SHORT_ID ? null : after,
        });
    if (counts && ids.length > 0) {
      const alsoByText = await ask(
        client,
        { ...filter, kind: ["task"], ids },
        { groups, counts: false, limit: ids.length },
      );
      found.counts.task =
        (found.counts.task ?? 0) + ids.length - alsoByText.hits.length;
    }
    const wantsTasks = !filter.kind || filter.kind.includes("task");
    const all = [
      ...(wantsTasks ? named.filter((hit) => isAhead(hit, after)) : []),
      ...found.hits.filter(({ id }) => !ids.includes(id)),
    ];
    const hits = all.slice(0, limit);
    const last = hits.at(-1);
    const pattern = matchPatterns(parsed, found.marks);
    const read = async (sql: string, of: Found["hits"]) =>
      of.length === 0
        ? []
        : (
            await client.query<Row>(sql, [
              JSON.stringify(of),
              pattern?.sql ?? null,
            ])
          ).rows;
    const shared = hits.filter(({ place }) => place === null);
    const placed = hits.filter(({ place }) => place !== null);
    const openTrash = (value: "on" | "off") =>
      filter.deleted &&
      client.query("SELECT set_config('buketz.base_trash', $1, true)", [value]);
    await openTrash("on");
    const placedRows = await read(
      filter.deleted ? TRASH_SQL : CONTENT_SQL,
      placed,
    );
    await openTrash("off");
    const hitRows = [
      ...placedRows,
      ...(shared.length === 0
        ? []
        : await withSharedPages(client, () => read(SHARED_SQL, shared))),
    ];
    const rowOf = new Map(hitRows.map((row) => [`${row.kind} ${row.id}`, row]));
    const rows = hits.flatMap(
      ({ kind, id }) => rowOf.get(`${kind} ${id}`) ?? [],
    );
    const selectNames = () =>
      selectShortIds(
        client,
        rows.flatMap((row) => taskOf(row) ?? []),
      );
    const shortIds = filter.deleted
      ? await withTrash(client, selectNames)
      : await selectNames();
    const symbolOf = await selectSymbolsOf(
      client,
      rows.filter(({ kind }) => WITH_SYMBOL.has(kind)).map(({ id }) => id),
    );
    return {
      items: rows.map(
        ({ ownTitle, part, cutStart, cutEnd, ...hit }): SearchHit => ({
          ...hit,
          shortId: shortIds.get(taskOf(hit) ?? "") ?? null,
          symbol: symbolOf(hit.id),
          deletion: hit.deletion ?? null,
          message: null,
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
        all.length > limit && last
          ? {
              score: last.score,
              at: last.at,
              kind: last.kind,
              id: last.id,
              byText: found.byText,
            }
          : null,
      counts: counts ? countsOf(found.counts) : null,
      notes: parsed.notes,
    };
  });
}

/** The task that a hit is or belongs to. */
const taskOf = ({ kind, id, parent }: Pick<Row, "kind" | "id" | "parent">) =>
  kind === "task" ? id : kind === "comment" ? parent?.id : undefined;

const WITH_SYMBOL = new Set<SearchKind>([
  "page",
  "board",
  "project",
  "teamspace",
  "base",
]);

/** A heading can be as long as any text, so only its beginning is returned. */
const HEADING_LENGTH = 500;

/** The table of something in a base, in the form of a path. */
const tablePath = (id: string) =>
  `(SELECT json_build_array(json_build_object('id', bt.id, 'title', bt.name)) FROM base_table bt WHERE bt.id = ${id})`;

/** What of the text `e.body` is shown, and in which section. `$2`: the pattern of a match. */
const EXCERPT_FROM = `
   CROSS JOIN LATERAL (
     SELECT coalesce(regexp_instr(e.body, $2::text, 1, 1, 0, 'i'), 0) AS at OFFSET 0) f
    LEFT JOIN search_section t ON (f.at > 0 OR e.kind = 'file') AND t.kind = e.kind AND t.object_id = e.object_id
   CROSS JOIN LATERAL (
     SELECT coalesce(t.starts[b.n], 1) AS start,
            -- The end of the text or the line break before the next part, exclusive. Without a match
            -- the content type of a file, its last part, is left out.
            least(length(e.body) + 1,
                  CASE WHEN f.at = 0 THEN nullif(t.starts[cardinality(t.starts)], 1)
                       ELSE t.starts[b.n + 1] END - 1) AS until,
            t.headings[b.n] AS heading, t.starts[array_position(t.headings, t.headings[b.n])] AS heading_at
       FROM (SELECT width_bucket(f.at, t.starts) AS n) b) s
   CROSS JOIN LATERAL (SELECT greatest(s.start, f.at - ${EXCERPT_LEAD}) AS start) x`;
const EXCERPT_COLUMNS = `substr(e.body, x.start, least(${EXCERPT_LENGTH}, s.until - x.start)) AS part,
         x.start > s.start AS "cutStart", s.until >= x.start + ${EXCERPT_LENGTH} + 1 AS "cutEnd"`;
const HEADING_TEXT = `split_part(substr(e.body, s.heading_at, ${HEADING_LENGTH}), chr(10), 1)`;

// Read from the page, so that they are right before the index is rebuilt. The trash has only the index.
// Once for all that is said of them: every read under row level security looks up the places of the actor again.
const PAGE_LABELS_FROM = `
   CROSS JOIN LATERAL (
     SELECT CASE WHEN e.kind = 'page' THEN
              ARRAY(SELECT pl.label_id FROM page_label pl WHERE pl.page_id = e.object_id) END AS label_ids OFFSET 0) own`;

/** Of the hit e of a page, with the names of now. */
const pageLabels = (labelIds: string) =>
  `CASE WHEN e.kind = 'page' THEN (
     SELECT coalesce(json_agg(json_build_object('id', l.id, 'name', l.name) ORDER BY l.position, l.id), '[]')
       FROM label l WHERE l.id = ANY (${labelIds})) END`;

const pageType = (labelIds: string) =>
  `CASE WHEN e.kind = 'page' THEN json_build_object(
     'id', ${typeSql("e.workspace_id", labelIds)}, 'name', ${typeSql("e.workspace_id", labelIds, "name")}) END`;

// An excerpt never leaves the section that it names, so that whoever reads only that one finds all
// of it there.
const CONTENT_SQL = `
  WITH RECURSIVE hit AS (
    SELECT a.n, h.*
      FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS a (hit, n)
     CROSS JOIN LATERAL jsonb_to_record(a.hit) AS h (kind text, id uuid, place uuid, sees boolean)
  ), above (page_id, level, id, title, parent_id) AS (
    SELECT h.id, 1, u.id, u.title, u.parent_id
      FROM hit h JOIN page p ON p.id = h.id JOIN page u ON u.id = p.parent_id
     WHERE h.kind = 'page'
    UNION ALL
    SELECT a.page_id, a.level + 1, u.id, u.title, u.parent_id
      FROM above a JOIN page u ON u.id = a.parent_id
  )
  SELECT e.kind, e.object_id AS id, CASE WHEN e.kind = 'personal' THEN app.personal_name(e.object_id)
              WHEN e.title <> '' THEN e.title ELSE coalesce(o.title, '') END AS title,
         e.title <> '' AS "ownTitle",
         CASE WHEN e.parent_id IS NOT NULL
              THEN json_build_object('kind', e.parent_kind, 'id', e.parent_id) END AS parent,
         CASE WHEN e.kind = 'page' THEN (
           SELECT coalesce(json_agg(json_build_object('id', a.id, 'title', a.title) ORDER BY a.level DESC), '[]')
             FROM above a WHERE a.page_id = e.object_id)
              WHEN e.kind = 'base_entry' THEN ${tablePath("e.parent_id")} END AS path,
         ${pageLabels("own.label_ids")} AS labels,
         ${pageType("own.label_ids")} AS "pageType",
         json_build_object('id', w.id, 'name', w.name) AS workspace,
         json_build_object('id', p.id, 'kind', p.kind, 'name', ${placeNameSql("p", "pe")}, 'archived', pe.archived) AS place,
         to_char(e.changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "updatedOn",
         CASE WHEN h.sees THEN to_char(e.changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END
           AS "updatedAt",
         CASE WHEN c.imported_author IS NOT NULL
              THEN json_build_object('type', 'import', 'name', c.imported_author, 'importedBy', ${entryActor("c")})
              WHEN h.sees AND (e.kind = 'comment' OR num_nonnulls(e.person_id, e.token_name) > 0)
              THEN ${entryActor("e", "person_id")} END AS person,
         CASE WHEN e.kind = 'base_entry' AND s.heading <> 'description' THEN (
                SELECT json_build_object('id', bf.id, 'text', bf.name) FROM base_field bf WHERE bf.id = s.heading::uuid)
              WHEN e.kind = 'page' AND s.heading = ':values'
              THEN json_build_object('id', 'customFields', 'text', 'Eigenschaften')
              WHEN s.heading IS NOT NULL THEN json_build_object('id', s.heading, 'text',
           CASE WHEN e.kind = 'base_entry' THEN 'Beschreibung'
                WHEN e.kind = 'file' AND s.heading LIKE 'page:%' THEN 'Seite ' || split_part(s.heading, ':', 2)
                WHEN e.kind = 'file' AND s.heading LIKE 'slide:%' THEN 'Folie ' || split_part(s.heading, ':', 2)
                ELSE ${HEADING_TEXT} END) END AS section,
         -- A file without text is read all the same.
         CASE WHEN e.kind = 'file' THEN (
           SELECT CASE ft.state WHEN 'read' THEN 'read' WHEN 'empty' THEN 'read'
                    WHEN 'unreadable' THEN 'unreadable' ELSE 'pending' END
             FROM file fi LEFT JOIN file_text ft ON ft.file_id = fi.id AND ft.number = fi.version
            WHERE fi.id = e.object_id) END AS "contentState",
         ${EXCERPT_COLUMNS}
    FROM hit h
    JOIN search_entry e ON e.kind = h.kind AND e.object_id = h.id
    JOIN workspace w ON w.id = e.workspace_id
    JOIN place p ON p.id = h.place
    JOIN search_entry pe ON pe.kind = p.kind AND pe.object_id = p.id
    LEFT JOIN task_comment c ON e.kind = 'comment' AND c.id = e.object_id
    LEFT JOIN search_entry o ON o.kind = e.parent_kind AND o.object_id = e.parent_id
    ${PAGE_LABELS_FROM}
    ${EXCERPT_FROM}
   ORDER BY h.n`;

// Inside withSharedPages. Says nothing of the place, the pages above, labels, type, values of fields and who worked
// when. A page with values has a shared_page as well, which comes first.
const SHARED_SQL = `
  SELECT 'page' AS kind, e.object_id AS id, e.title, true AS "ownTitle", NULL AS parent, NULL AS path,
         NULL AS labels, NULL AS "pageType", json_build_object('id', w.id, 'name', w.name) AS workspace, NULL AS place,
         ${utcDate("e.changed_at")} AS "updatedOn", NULL AS "updatedAt", NULL AS person,
         CASE WHEN s.heading IS NOT NULL
              THEN json_build_object('id', s.heading, 'text', ${HEADING_TEXT}) END AS section,
         NULL AS "contentState", ${EXCERPT_COLUMNS}
    FROM jsonb_array_elements($1::jsonb) AS a (hit)
    JOIN LATERAL (
      SELECT x.kind, x.object_id, x.workspace_id, x.title, x.body, x.changed_at FROM search_entry x
       WHERE x.kind IN ('shared_page', 'page') AND x.object_id = (a.hit ->> 'id')::uuid
       ORDER BY x.kind DESC LIMIT 1) e ON true
    JOIN workspace w ON w.id = e.workspace_id
    ${EXCERPT_FROM}`;

// Under the policy of app.search_trash_entry, which asks for the right and for the end anew. Of a deleted
// place, which is its own place, that is all there is to read.
const TRASH_SQL = `
  WITH hit AS (
    SELECT a.n, h.*
      FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS a (hit, n)
     CROSS JOIN LATERAL jsonb_to_record(a.hit) AS h (kind text, id uuid, place uuid, archived boolean, places uuid[],
       "hiddenPlaces" integer, below integer, "deletedWith" uuid, sees boolean)
  )
  SELECT e.kind, e.object_id AS id, e.title, true AS "ownTitle",
         -- It takes the table to restore them.
         CASE WHEN i.table_id IS NOT NULL
              THEN json_build_object('kind', 'base_table', 'id', i.table_id) END AS parent,
         ${tablePath("i.table_id")} AS path,
         ${pageLabels("e.label_ids")} AS labels,
         ${pageType("e.label_ids")} AS "pageType",
         json_build_object('id', w.id, 'name', w.name) AS workspace,
         CASE WHEN h.place = h.id
              THEN json_build_object('id', h.id, 'kind', h.kind, 'name', e.title, 'archived', h.archived)
              ELSE json_build_object('id', p.id, 'kind', p.kind, 'name', ${placeNameSql("p", "pe")}, 'archived', pe.archived) END
           AS place,
         ${utcDate("e.deleted_at")} AS "updatedOn",
         d.at AS "updatedAt",
         d.person,
         NULL AS section, NULL AS "contentState",
         json_build_object(
           'deletedAt', d.at,
           'deletedOn', ${utcDate("e.deleted_at")},
           'deletedBy', d.person,
           'restorableUntil', d.until,
           -- At least 1: the day of the end is still open.
           'daysLeft', CASE WHEN d.until IS NOT NULL THEN
             greatest(1, ceil(extract(epoch FROM d.until::timestamptz - now()) / 86400)::integer) END,
           'below', h.below,
           'deletedWith', h."deletedWith",
           'places', (
             SELECT COALESCE(json_agg(json_build_object('id', q.id, 'kind', q.kind, 'name', ${placeNameSql("q", "qe")})
                                      ORDER BY lower(qe.title), q.id), '[]')
               FROM place q JOIN search_entry qe ON qe.kind = q.kind AND qe.object_id = q.id
              WHERE q.id = ANY (h.places)),
           'hiddenPlaces', h."hiddenPlaces",
           'version', COALESCE(i.version, e.version)) AS deletion,
         substr(e.body, x.start, ${EXCERPT_LENGTH}) AS part,
         x.start > 1 AS "cutStart", length(e.body) >= x.start + ${EXCERPT_LENGTH} AS "cutEnd"
    FROM hit h
    JOIN search_trash_entry e ON e.kind = h.kind AND e.object_id = h.id
    JOIN workspace w ON w.id = e.workspace_id
    LEFT JOIN place p ON p.id = h.place
    LEFT JOIN search_entry pe ON pe.kind = p.kind AND pe.object_id = p.id
    -- What is in a base gets new versions in the trash as well, when something else there changes.
    LEFT JOIN LATERAL (
      SELECT NULL::uuid AS table_id, b.version FROM base_table_with_trash b WHERE e.kind = 'base_table' AND b.id = e.object_id
      UNION ALL
      SELECT b.table_id, b.version FROM base_field_with_trash b WHERE e.kind = 'base_field' AND b.id = e.object_id
      UNION ALL
      SELECT b.table_id, b.version FROM base_entry_with_trash b WHERE e.kind = 'base_entry' AND b.id = e.object_id) i ON true
   CROSS JOIN LATERAL (
     SELECT CASE WHEN h.sees THEN ${instant("e.deleted_at")} END AS at,
            CASE WHEN h.sees THEN ${entryActor("e", "deleted_by", "deleted_token_name")} END AS person,
            CASE WHEN h.sees THEN ${restorableUntil("e.workspace_id", "e.deleted_at")}
                 ELSE ${restorableDay("e.workspace_id", "e.deleted_at")} END AS until) d
   CROSS JOIN LATERAL (
     SELECT greatest(1, coalesce(regexp_instr(e.body, $2::text, 1, 1, 0, 'i'), 0) - ${EXCERPT_LEAD}) AS start) x
   WHERE pe.object_id IS NOT NULL OR h.place = h.id
   ORDER BY h.n`;
