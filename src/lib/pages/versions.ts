import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { EntryActor } from "@/lib/tasks/sql";
import {
  comparePages,
  openPage,
  type Source,
  type StoredPage,
  type VersionSide,
} from "./collab";
import { convertContent, type ContentFormat } from "./content-read";
import {
  selectRevision,
  VERSION_COLUMNS,
  VERSION_HAS_CONTENT,
} from "./content-sql";
import { selectTitles } from "./content-titles";
import { checkEditable, lockEditable } from "./content-write";
import type { Heading } from "./format/html";
import { UUID } from "./read";
import {
  PAGE_TITLE_MAX_LENGTH,
  normalizePageTitle,
  type SaveReason,
  type VERSION_REASONS,
} from "./rules";
import { saveVersion, type PageState } from "./version-save";

/**
 * The versions of a page for who may see the history of its place. Nobody changes one afterwards.
 * An entry that only tells of a new title or type has no content and is none.
 */

export type PageVersion = {
  /** Rises with every version, with gaps. Not the version of the page. */
  number: number;
  title: string;
  type: string;
  reason: (typeof VERSION_REASONS)[number];
  /** Only of a version that somebody asked for. */
  name: string | null;
  /** Of the blocks, null for one that holds Markdown. */
  format: number | null;
  /** Of the content. Null like the format. */
  revision: number | null;
  /** Everybody with a change since the version before, in the order they began. */
  actors: EntryActor[];
  createdAt: string;
};

type Refused = { status: "not_found" | "forbidden" };

/** The place of the page, if the actor may see the history there. */
export async function checkHistory(
  client: PoolClient,
  pageId: string,
): Promise<{ status: "ok"; placeId: string } | Refused> {
  const { rows } = await client.query<{ placeId: string; allowed: boolean }>(
    `SELECT place_id AS "placeId", app.has_place_permission(place_id, 'project.history') AS allowed
       FROM page WHERE id = $1`,
    [pageId],
  );
  if (!rows[0]) return { status: "not_found" };
  return rows[0].allowed
    ? { status: "ok", placeId: rows[0].placeId }
    : { status: "forbidden" };
}

export type ListPageVersionsResult =
  { status: "ok"; items: PageVersion[]; next: number | null } | Refused;

/** The versions of a page, oldest first or backwards. after is the number of a version. */
export function listPageVersions(
  actor: Actor,
  pageId: string,
  input: { descending: boolean; limit: number; after: number | null },
): Promise<ListPageVersionsResult> {
  if (!UUID.test(pageId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    const access = await checkHistory(client, pageId);
    if (access.status !== "ok") return access;
    const [compare, direction] = input.descending
      ? ["<", "DESC"]
      : [">", "ASC"];
    const { rows } = await client.query<PageVersion>(
      `SELECT ${VERSION_COLUMNS} FROM page_version v
        WHERE v.page_id = $1 AND ${VERSION_HAS_CONTENT}
          AND ($2::integer IS NULL OR v.number ${compare} $2)
        ORDER BY v.number ${direction}
        LIMIT $3`,
      [pageId, input.after, input.limit + 1],
    );
    const items = rows.slice(0, input.limit);
    return {
      status: "ok" as const,
      items,
      next: rows.length > input.limit ? items.at(-1)!.number : null,
    };
  });
}

/** A version, or an entry without content, which only tells of a new page, title or type. */
export type PageHistoryEntry = PageVersion & {
  hasContent: boolean;
  /** Title and type of the entry before, null for the first one. */
  before: { title: string; type: string } | null;
};

export type ListPageHistoryResult =
  { status: "ok"; items: PageHistoryEntry[]; next: number | null } | Refused;

/**
 * Everything stored about the changes of a page, the newest first. after is the number of an entry.
 * An entry with content that also has another title or type is about both.
 */
export function listPageHistory(
  actor: Actor,
  pageId: string,
  input: {
    limit: number;
    after: number | null;
    /** All entries without it. */
    about?: "content" | "details";
  },
): Promise<ListPageHistoryResult> {
  if (!UUID.test(pageId)) return Promise.resolve({ status: "not_found" });
  const about = {
    content: `(${VERSION_HAS_CONTENT} OR b.number IS NULL)`,
    details: "(b.title <> v.title OR b.type_id <> v.type_id)",
  };
  return withActingAccount(actor, async (client) => {
    const access = await checkHistory(client, pageId);
    if (access.status !== "ok") return access;
    const { rows } = await client.query<PageHistoryEntry>(
      `SELECT ${VERSION_COLUMNS}, ${VERSION_HAS_CONTENT} AS "hasContent",
              CASE WHEN b.number IS NOT NULL
                   THEN json_build_object('title', b.title, 'type', b.type_id) END AS before
         FROM page_version v
         LEFT JOIN LATERAL (
           SELECT o.number, o.title, o.type_id FROM page_version o
            WHERE o.page_id = v.page_id AND o.number < v.number
            ORDER BY o.number DESC LIMIT 1) b ON true
        WHERE v.page_id = $1 AND ($2::integer IS NULL OR v.number < $2)
          AND ${input.about ? about[input.about] : "true"}
        ORDER BY v.number DESC
        LIMIT $3`,
      [pageId, input.after, input.limit + 1],
    );
    const items = rows.slice(0, input.limit);
    return {
      status: "ok" as const,
      items,
      next: rows.length > input.limit ? items.at(-1)!.number : null,
    };
  });
}

export type StoredVersion = {
  title: string;
  type: string;
  source: Source | StoredPage;
};

/** Null if the page has no such version, or for an entry that is none. */
export async function selectVersion(
  client: PoolClient,
  pageId: string,
  number: number,
): Promise<StoredVersion | null> {
  const { rows } = await client.query<{
    id: string;
    title: string;
    type: string;
    markdown: string | null;
    json: string | null;
  }>(
    `SELECT v.page_id AS id, v.title, v.type_id AS type, v.content AS markdown,
            v.blocks::text AS json
       FROM page_version v
      WHERE v.page_id = $1 AND v.number = $2 AND ${VERSION_HAS_CONTENT}`,
    [pageId, number],
  );
  if (!rows[0]) return null;
  const { id, title, type, markdown, json } = rows[0];
  const source: Source | StoredPage =
    json === null ? { format: 0, pageId: id, markdown: markdown! } : { json };
  return { title, type, source };
}

/**
 * The content of a version in UTF-8. Objects it points to have their current title, and only if the
 * actor may see them. Throws a ConversionError when there is no time for the conversion.
 */
export async function readPageVersion(
  actor: Actor,
  pageId: string,
  number: number,
  format: ContentFormat,
  { embedded = false } = {},
): Promise<
  | {
      status: "ok";
      body: Uint8Array<ArrayBuffer>;
      /** Only with embedded HTML. */
      headings?: Heading[];
    }
  | Refused
> {
  if (!UUID.test(pageId)) return { status: "not_found" };
  const found = await withActingAccount(actor, async (client) => {
    const access = await checkHistory(client, pageId);
    if (access.status !== "ok") return access;
    const version = await selectVersion(client, pageId, number);
    if (!version) return { status: "not_found" as const };
    return { ...access, source: version.source };
  });
  if (found.status !== "ok") return found;
  const { placeId, source } = found;
  const converted = await convertContent(
    actor,
    placeId,
    source,
    format,
    embedded,
  );
  return { status: "ok", ...converted };
}

/**
 * What differs between two versions of a page: a PageComparison as JSON in UTF-8. Objects they point
 * to show their title only if the actor may see them. `unchanged` adds the HTML of what is the same,
 * `embedded` makes it HTML for a page of the interface. Throws a ConversionError when there is no
 * time for the conversion.
 */
export async function comparePageVersions(
  actor: Actor,
  pageId: string,
  from: number,
  to: number,
  { unchanged = false, embedded = false } = {},
): Promise<{ status: "ok"; body: Uint8Array<ArrayBuffer> } | Refused> {
  if (!UUID.test(pageId)) return { status: "not_found" };
  const found = await withActingAccount(actor, async (client) => {
    const access = await checkHistory(client, pageId);
    if (access.status !== "ok") return access;
    const before = await selectVersion(client, pageId, from);
    const after = await selectVersion(client, pageId, to);
    return before && after
      ? { ...access, before, after }
      : { status: "not_found" as const };
  });
  if (found.status !== "ok") return found;
  const open = async (number: number, version: StoredVersion) => {
    const { title, type, source } = version;
    const opened = await openPage(source);
    if (!opened.ok) throw new Error("The stored page cannot be read");
    const side: VersionSide = { number, title, type };
    const { page, targets } = opened;
    return { side, targets, stored: { page, isMarkdown: !("json" in source) } };
  };
  const [before, after] = await Promise.all([
    open(from, found.before),
    open(to, found.after),
  ]);
  const targets = [...before.targets, ...after.targets];
  const titles =
    targets.length === 0
      ? []
      : await withActingAccount(actor, (client) =>
          selectTitles(client, found.placeId, targets),
        );
  const body = await comparePages({
    from: before.side,
    to: after.side,
    before: before.stored,
    after: after.stored,
    titles,
    unchanged,
    embedded,
  });
  return { status: "ok", body };
}

/**
 * The current content for savePageState, in front of its transaction because it converts. Needs the
 * right to edit. Throws a ConversionError when there is no time for the conversion.
 */
export async function readPageState(
  actor: Actor,
  pageId: string,
): Promise<{ status: "ok"; state: PageState } | Refused> {
  if (!UUID.test(pageId)) return { status: "not_found" };
  const read = await withActingAccount(actor, async (client) => {
    const access = await checkEditable(client, pageId);
    return access.status === "ok"
      ? { status: "ok" as const, stored: await selectRevision(client, pageId) }
      : access;
  });
  if (read.status !== "ok") return read;
  const { stored } = read;
  const opened = stored?.source && (await openPage(stored.source));
  if (!opened?.ok) throw new Error("The stored page cannot be read");
  const json = Buffer.from(opened.page).toString();
  return { status: "ok", state: { revision: stored!.current, json } };
}

async function lockAndSave(
  client: PoolClient,
  pageId: string,
  state: PageState,
  reason: SaveReason,
  name?: string,
): Promise<{ status: "ok"; number: number | null } | Refused> {
  const access = await lockEditable(client, pageId);
  if (access.status !== "ok") return access;
  const number = await saveVersion(client, pageId, state, reason, name);
  return { status: "ok", number };
}

/**
 * Saves what readPageState gave as a version for the reason, if anything in it is new; otherwise
 * the number is null. A write that knows the content already calls saveVersion instead.
 */
export function savePageState(
  actor: Actor,
  pageId: string,
  state: PageState,
  reason: Exclude<SaveReason, "requested">,
): Promise<{ status: "ok"; number: number | null } | Refused> {
  return withActingAccount(actor, (client) =>
    lockAndSave(client, pageId, state, reason),
  );
}

export type NamedVersion = { name: string; state: PageState };
export type VersionRefusal =
  Refused | { status: "invalid"; field: string; message: string };

/** The current content for saveNamedVersion. Converts it, so it belongs in front of a transaction. */
export async function prepareNamedVersion(
  actor: Actor,
  pageId: string,
  input: string,
): Promise<{ status: "prepared"; version: NamedVersion } | VersionRefusal> {
  if (!UUID.test(pageId)) return { status: "not_found" };
  const access = await withActingAccount(actor, (client) =>
    checkHistory(client, pageId),
  );
  if (access.status !== "ok") return access;
  const name = normalizePageTitle(input);
  if (name === null) {
    return {
      status: "invalid",
      field: "name",
      message: `The name is empty, longer than ${PAGE_TITLE_MAX_LENGTH} characters or holds control characters.`,
    };
  }
  const read = await readPageState(actor, pageId);
  if (read.status !== "ok") return read;
  return { status: "prepared", version: { name, state: read.state } };
}

/** Saves a version on request, also when nothing has changed since the last one. */
export function saveNamedVersion(
  actor: Actor,
  pageId: string,
  { name, state }: NamedVersion,
): Promise<{ status: "saved"; version: PageVersion } | Refused> {
  return withActingAccount(actor, async (client) => {
    const access = await checkHistory(client, pageId);
    if (access.status !== "ok") return access;
    const saved = await lockAndSave(client, pageId, state, "requested", name);
    if (saved.status !== "ok") return saved;
    const { rows } = await client.query<PageVersion>(
      `SELECT ${VERSION_COLUMNS} FROM page_version v WHERE v.page_id = $1 AND v.number = $2`,
      [pageId, saved.number],
    );
    return { status: "saved" as const, version: rows[0]! };
  });
}
