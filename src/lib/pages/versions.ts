import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { FieldValues } from "@/lib/fields/values";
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
  VERSION_LABELS,
  VERSION_TYPE,
  versionIsSeen,
  versionLabelIds,
} from "./content-sql";
import { selectTitles } from "./content-titles";
import { checkEditable, lockEditable } from "./content-write";
import type { Heading } from "./format/html";
import { typeSql } from "./page-types";
import { labelsSql, UUID } from "./read";
import {
  PAGE_TITLE_MAX_LENGTH,
  normalizePageTitle,
  type VERSION_REASONS,
} from "./rules";
import { saveVersion, type PageState } from "./version-save";

/**
 * The versions of a page for who may see the history of its place. Nobody changes one afterwards.
 * An entry that only tells of a new title, labels or values of fields has no content and is none.
 */

export type PageVersion = {
  /** Rises with every version, with gaps. Not the version of the page. */
  number: number;
  title: string;
  /** In the order of the catalog, inactive ones too. */
  labels: string[];
  /** Deprecated, see page-types.ts. */
  type: string;
  /** Each as it was: the field may have another type by now, or be none the actor sees. */
  customFields: FieldValues;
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
  | {
      status: "ok";
      items: PageVersion[];
      next: number | null;
      /** Whether some of the history of the page belongs to another place, where the actor may not see it. */
      hidden: boolean;
    }
  | Refused;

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
        WHERE v.page_id = $1 AND ${VERSION_HAS_CONTENT} AND ${versionIsSeen("v")}
          AND ($2::integer IS NULL OR v.number ${compare} $2)
        ORDER BY v.number ${direction}
        LIMIT $3`,
      [pageId, input.after, input.limit + 1],
    );
    const items = rows.slice(0, input.limit);
    const hides = await client.query<{ hidden: boolean }>(
      "SELECT app.hides_page_past($1) AS hidden",
      [pageId],
    );
    return {
      status: "ok" as const,
      items,
      next: rows.length > input.limit ? items.at(-1)!.number : null,
      hidden: hides.rows[0]!.hidden,
    };
  });
}

/** A version, or an entry without content, which only tells of a new page, title, labels or values of fields. */
export type PageHistoryEntry = PageVersion & {
  hasContent: boolean;
  /** Whether the page began with it. */
  isFirst: boolean;
  /** Of the entry before, null for the first one and when the actor may not see that. */
  before: Pick<
    PageVersion,
    "title" | "labels" | "type" | "customFields"
  > | null;
};

export type ListPageHistoryResult =
  { status: "ok"; items: PageHistoryEntry[]; next: number | null } | Refused;

/**
 * Everything stored about the changes of a page, the newest first. after is the number of an entry.
 * An entry with content that also has another title, other labels or values is about both.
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
    content: `(${VERSION_HAS_CONTENT} OR e.number IS NULL)`,
    // An entry without content is about them, also where the one before is hidden.
    details: `(b.title <> v.title OR b.number IS NOT NULL AND ${versionLabelIds("b")} <> ${versionLabelIds("v")}
               OR b.field_values <> v.field_values
               OR NOT ${VERSION_HAS_CONTENT} AND e.number IS NOT NULL AND b.number IS NULL)`,
  };
  return withActingAccount(actor, async (client) => {
    const access = await checkHistory(client, pageId);
    if (access.status !== "ok") return access;
    const { rows } = await client.query<PageHistoryEntry>(
      `SELECT ${VERSION_COLUMNS}, ${VERSION_HAS_CONTENT} AS "hasContent",
              e.number IS NULL AS "isFirst",
              CASE WHEN b.number IS NOT NULL
                   THEN json_build_object('title', b.title, 'labels', ${labelsSql(versionLabelIds("b"))},
                     'type', ${typeSql("b.workspace_id", versionLabelIds("b"))},
                     'customFields', b.field_values) END AS before
         FROM page_version v
        CROSS JOIN LATERAL (SELECT app.page_entry_before(v.page_id, v.number) AS number) e
         LEFT JOIN page_version b ON b.page_id = v.page_id AND b.number = e.number AND ${versionIsSeen("b")}
        WHERE v.page_id = $1 AND ${versionIsSeen("v")} AND ($2::integer IS NULL OR v.number < $2)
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

export type StoredVersion = Pick<
  PageVersion,
  "title" | "labels" | "type" | "customFields"
> & {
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
    labels: string[];
    type: string;
    customFields: FieldValues;
    markdown: string | null;
    json: string | null;
  }>(
    `SELECT v.page_id AS id, v.title, ${VERSION_LABELS}, ${VERSION_TYPE},
            v.field_values AS "customFields", v.content AS markdown, v.blocks::text AS json
       FROM page_version v
      WHERE v.page_id = $1 AND v.number = $2 AND ${VERSION_HAS_CONTENT}
        AND ${versionIsSeen("v")}`,
    [pageId, number],
  );
  if (!rows[0]) return null;
  const { id, markdown, json, ...about } = rows[0];
  const source: Source | StoredPage =
    json === null ? { format: 0, pageId: id, markdown: markdown! } : { json };
  return { ...about, source };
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
    const { source, ...about } = version;
    const opened = await openPage(source);
    if (!opened.ok) throw new Error("The stored page cannot be read");
    const side: VersionSide = { number, ...about };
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
 * The current content for a version, in front of its transaction because it converts. Needs the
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
    const editable = await lockEditable(client, pageId);
    if (editable.status !== "ok") return editable;
    const number = await saveVersion(client, pageId, state, "requested", name);
    const { rows } = await client.query<PageVersion>(
      `SELECT ${VERSION_COLUMNS} FROM page_version v WHERE v.page_id = $1 AND v.number = $2`,
      [pageId, number],
    );
    return { status: "saved" as const, version: rows[0]! };
  });
}
