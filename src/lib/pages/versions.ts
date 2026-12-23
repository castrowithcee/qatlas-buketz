import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { entryActor, instant, type EntryActor } from "@/lib/tasks/sql";
import { openPage, type Source, type StoredPage } from "./collab";
import { convertContent, type ContentFormat } from "./content-read";
import { selectRevision } from "./content-sql";
import { checkEditable } from "./content-write";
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

const COLUMNS = `v.number, v.title, v.type_id AS type, v.reason, v.name, v.format, v.revision,
  (SELECT COALESCE(json_agg(${entryActor("a", "account_id")} ORDER BY a.position), '[]'::json)
     FROM page_version_actor a WHERE a.page_id = v.page_id AND a.number = v.number) AS actors,
  ${instant("v.created_at")} AS "createdAt"`;
const HAS_CONTENT = "(v.content IS NOT NULL OR v.blocks IS NOT NULL)";

type Refused = { status: "not_found" | "forbidden" };

/** The place of the page, if the actor may see the history there. */
async function checkHistory(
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
      `SELECT ${COLUMNS} FROM page_version v
        WHERE v.page_id = $1 AND ${HAS_CONTENT}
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

/**
 * The content of a version in UTF-8. Objects it points to have their current title, and only if the
 * actor may see them. Throws a ConversionError when there is no time for the conversion.
 */
export async function readPageVersion(
  actor: Actor,
  pageId: string,
  number: number,
  format: ContentFormat,
): Promise<{ status: "ok"; body: Uint8Array<ArrayBuffer> } | Refused> {
  if (!UUID.test(pageId)) return { status: "not_found" };
  const found = await withActingAccount(actor, async (client) => {
    const access = await checkHistory(client, pageId);
    if (access.status !== "ok") return access;
    const { rows } = await client.query<{
      id: string;
      markdown: string | null;
      json: string | null;
    }>(
      `SELECT v.page_id AS id, v.content AS markdown, v.blocks::text AS json FROM page_version v
        WHERE v.page_id = $1 AND v.number = $2 AND ${HAS_CONTENT}`,
      [pageId, number],
    );
    if (!rows[0]) return { status: "not_found" as const };
    const { id, markdown, json } = rows[0];
    const source: Source | StoredPage =
      json === null ? { format: 0, pageId: id, markdown: markdown! } : { json };
    return { ...access, source };
  });
  if (found.status !== "ok") return found;
  const { placeId, source } = found;
  const { body } = await convertContent(actor, placeId, source, format);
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
  await client.query("SELECT 1 FROM page WHERE id = $1 FOR KEY SHARE", [
    pageId,
  ]);
  const access = await checkEditable(client, pageId);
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
      `SELECT ${COLUMNS} FROM page_version v WHERE v.page_id = $1 AND v.number = $2`,
      [pageId, saved.number],
    );
    return { status: "saved" as const, version: rows[0]! };
  });
}
