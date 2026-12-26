import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { withoutMentions } from "@/lib/notifications/text-mentions";
import { clientHasPlacePermission } from "@/lib/permissions";
import { recordChange } from "@/lib/sync";
import {
  PAGE_FIELDS,
  UUID,
  isPageOf,
  selectPage,
  type Page,
  type PagePlace,
} from "./read";
import { saveSoon, type PageRow } from "./content-sql";
import { findHidden } from "./content-titles";
import {
  NO_CONTENT,
  checkWritable,
  insertFirstContent,
  type ContentRefusal,
  type Locked,
  type NewContent,
} from "./content-write";
import { PAGE_TITLE_MAX_LENGTH, normalizePageTitle } from "./rules";
import { saveVersion } from "./version-save";

/**
 * Title and type of a page. Every change names the version it is based on and adds a new one with
 * its actor. The content has revisions of its own, see content-write.ts.
 */

export type PageRefusal = Extract<ContentRefusal, { status: "invalid" }>;

const INVALID_TYPE: PageRefusal = {
  status: "invalid",
  field: "type",
  message: "Not an active page type of this workspace.",
};

export const INVALID_TITLE: PageRefusal = {
  status: "invalid",
  field: "title",
  message: `The title is empty, longer than ${PAGE_TITLE_MAX_LENGTH} characters or holds control characters.`,
};

export async function isActiveType(
  client: PoolClient,
  workspaceId: string,
  type: string,
): Promise<boolean> {
  if (!UUID.test(type)) return false;
  const result = await client.query(
    "SELECT 1 FROM page_type WHERE workspace_id = $1 AND id = $2 AND active",
    [workspaceId, type],
  );
  return result.rows.length === 1;
}

/**
 * Adds the entry that names who set title and type, which the page then refers to. Needs the lock of
 * the page. Versions with content come from version-save.ts.
 */
async function insertTitle(
  client: PoolClient,
  actor: Actor,
  version: {
    pageId: string;
    workspaceId: string;
    title: string;
    type: string;
    /** Only of a page that still has its content as Markdown. */
    content: string | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO page_version
       (page_id, workspace_id, number, title, type_id, content, created_by, created_by_token)
     VALUES ($1, $2, app.next_page_version($1), $3, $4, $5, $6, $7)`,
    [
      version.pageId,
      version.workspaceId,
      version.title,
      version.type,
      version.content,
      actor.accountId,
      actor.tokenId ?? null,
    ],
  );
}

export type PageTitle = {
  title: string;
  type: string;
  /** The text of a page that still has its content as Markdown. */
  content: string | null;
};

export async function selectTitle(
  client: PoolClient,
  pageId: string,
): Promise<PageTitle> {
  const { rows } = await client.query<PageTitle>(
    `SELECT p.title, p.type_id AS type,
            CASE WHEN h.state_revision IS NULL THEN v.content END AS content
       FROM page p JOIN page_head h ON h.page_id = p.id
       LEFT JOIN page_version v ON v.page_id = p.id AND v.number = p.title_version
      WHERE p.id = $1`,
    [pageId],
  );
  return rows[0]!;
}

/** Gives the page title and type with a new version of it. Needs the lock of its row. */
export async function updateTitle(
  client: PoolClient,
  actor: Actor,
  page: PageRow,
  next: PageTitle,
): Promise<void> {
  const { id, workspaceId } = page;
  await insertTitle(client, actor, { pageId: id, workspaceId, ...next });
  await client.query(
    "UPDATE page SET title = $2, type_id = $3, version = version + 1 WHERE id = $1",
    [id, next.title, next.type],
  );
  // With its text the entry is a version already.
  if (next.content === null) await saveSoon(client, id.toLowerCase());
}

/** Whether no restriction keeps the actor from putting pages below this one, null for the top level. */
export async function mayAddBelow(
  client: PoolClient,
  parentId: string | null,
): Promise<boolean> {
  if (parentId === null) return true;
  const { rows } = await client.query<{ allowed: boolean }>(
    "SELECT app.may_add_below_page($1) AS allowed",
    [parentId],
  );
  return rows[0]!.allowed;
}

/** Of a page below another one that both have the same list, only the upper one is looked at. */
async function selectRestrictions(client: PoolClient, pageIds: string[]) {
  const { rows } = await client.query<{
    mayChange: boolean;
    mayLeave: boolean;
  }>(
    `SELECT COALESCE(bool_and(app.may_change_page(p.id)), true) AS "mayChange",
            COALESCE(bool_and(app.restricting_page(p.id) IS NULL
              OR app.has_place_permission(p.place_id, 'project.manage')), true) AS "mayLeave"
       FROM page p LEFT JOIN page a ON a.id = p.parent_id AND a.id = ANY ($1::uuid[])
      WHERE p.id = ANY ($1::uuid[])
        AND (a.id IS NULL OR p.restricted OR (a.restricted AND NOT a.restricted_subpages))`,
    [pageIds],
  );
  return rows[0]!;
}

/** Whether no restriction of one of the pages keeps the actor from moving or deleting them all. */
export async function mayChangeAll(
  client: PoolClient,
  pageIds: string[],
): Promise<boolean> {
  return (await selectRestrictions(client, pageIds)).mayChange;
}

/**
 * Why a restriction of one of the pages keeps the actor from taking them to another place, null when none does.
 * `managers_only`: it could change them. But where it manages a place itself, it would end the restriction there.
 */
export async function refuseLeaving(
  client: PoolClient,
  pageIds: string[],
): Promise<{ status: "restricted" | "managers_only" } | null> {
  const { mayChange, mayLeave } = await selectRestrictions(client, pageIds);
  if (!mayChange) return { status: "restricted" };
  return mayLeave ? null : { status: "managers_only" };
}

/** Takes the lock of the tree the page is in; does nothing for a page the actor does not see. */
export async function lockTreeOf(
  client: PoolClient,
  pageId: string,
): Promise<void> {
  await client.query(
    "SELECT app.lock_page_tree(workspace_id) FROM page WHERE id = $1",
    [pageId],
  );
}

/** Records that something around the page changed, such as whether it has subpages. */
export async function recordPage(
  client: PoolClient,
  workspaceId: string,
  placeId: string,
  pageId: string,
): Promise<void> {
  const { rows } = await client.query<{ version: number }>(
    "SELECT version FROM page WHERE id = $1",
    [pageId],
  );
  await recordChange(client, {
    workspaceId,
    projectId: placeId,
    objectType: "page",
    objectId: pageId.toLowerCase(),
    kind: "upsert",
    version: rows[0]!.version,
  });
}

/** Records the change and returns the page as it is now. */
export async function finish(
  client: PoolClient,
  workspaceId: string,
  placeId: string,
  pageId: string,
): Promise<Page> {
  const page = (await selectPage(client, pageId, PAGE_FIELDS)) as Page;
  await recordChange(client, {
    workspaceId,
    projectId: placeId,
    objectType: "page",
    objectId: page.id,
    kind: "upsert",
    version: page.version,
  });
  return page;
}

export type CreatePageResult =
  | { status: "created"; page: Page }
  /** restricted: only others may add pages below the parent. */
  | { status: "not_found" | "forbidden" | "archived" | "restricted" }
  | PageRefusal
  | Extract<ContentRefusal, { status: "unknown_target" }>;

/** Creates a page with its first version at the end of its level. */
export async function createPage(
  actor: Actor,
  place: PagePlace,
  input: {
    title: string;
    type: string;
    /** From prepareNewContent. */
    content?: NewContent;
    parentId?: string | null;
  },
): Promise<CreatePageResult> {
  const title = normalizePageTitle(input.title);
  if (title === null) return INVALID_TITLE;
  const { change, newTargets } = input.content ?? NO_CONTENT;
  return withActingAccount(actor, async (client) => {
    const may = (permission: "project.view" | "project.edit") =>
      clientHasPlacePermission(client, place.kind, place.id, permission);
    if (!(await may("project.view"))) return { status: "not_found" as const };
    if (!(await may("project.edit"))) return { status: "forbidden" as const };
    const found = await client.query<{ workspaceId: string; open: boolean }>(
      `SELECT workspace_id AS "workspaceId", app.lock_page_tree(workspace_id),
              app.place_is_open(id) AS open
         FROM place WHERE id = $1`,
      [place.id],
    );
    const { workspaceId, open } = found.rows[0]!;
    // Behind the lock of the tree: who moves pages holds that one while waiting for their files.
    const target = await findHidden(client, place.id, newTargets);
    if (target) return { status: "unknown_target" as const, target };
    if (!open) return { status: "archived" as const };
    const parentId = input.parentId ?? null;
    if (parentId !== null && !(await isPageOf(client, place.id, parentId))) {
      return {
        status: "invalid" as const,
        field: "parentId",
        message: "Not a page of this place.",
      };
    }
    if (!(await mayAddBelow(client, parentId))) {
      return { status: "restricted" as const };
    }
    if (!(await isActiveType(client, workspaceId, input.type))) {
      return INVALID_TYPE;
    }
    const id = randomUUID();
    // The lock of the tree keeps two new pages of a level apart.
    const level =
      parentId === null
        ? "place_id = $3 AND parent_id IS NULL"
        : "parent_id = $4";
    await client.query(
      `INSERT INTO page
         (id, workspace_id, place_id, parent_id, position, title, type_id, created_by, created_by_token)
       SELECT $1::uuid, $2::uuid, $3::uuid, $4::uuid, COALESCE(max(position), 0) + 1,
              $5::text, $6::uuid, $7::uuid, $8::uuid
         FROM page WHERE ${level}`,
      [
        id,
        workspaceId,
        place.id,
        parentId,
        title,
        input.type,
        actor.accountId,
        actor.tokenId ?? null,
      ],
    );
    await insertTitle(client, actor, {
      pageId: id,
      workspaceId,
      title,
      type: input.type,
      content: null,
    });
    const fill = () =>
      insertFirstContent(client, actor, { id, workspaceId }, change);
    await (input.content?.isCopy ? withoutMentions(client, fill) : fill());
    if (parentId !== null) {
      await recordPage(client, workspaceId, place.id, parentId);
    }
    return {
      status: "created" as const,
      page: await finish(client, workspaceId, place.id, id),
    };
  });
}

export type ChangePageResult =
  | { status: "changed"; page: Page }
  | { status: "not_found" | "forbidden" }
  | Locked
  | PageRefusal
  | VersionConflict;

/**
 * Adds a version with the title, the type or both. What is not given stays as it is, and without an
 * actual change there is no new version.
 */
export async function changePage(
  actor: Actor,
  pageId: string,
  change: { version: number; title?: string; type?: string },
): Promise<ChangePageResult> {
  const newTitle =
    change.title === undefined ? undefined : normalizePageTitle(change.title);
  if (newTitle === null) return INVALID_TITLE;
  if (!UUID.test(pageId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    // Before the row lock, so that the page does not change its place underneath.
    await lockTreeOf(client, pageId);
    // That of the tree also keeps the protection as it is.
    const access = await checkWritable(client, pageId);
    if (access.status !== "ok") return access;
    const { workspaceId, placeId } = access;
    const conflict = await lockVersion(client, "page", pageId, change.version);
    if (conflict) return conflict;
    const before = await selectTitle(client, pageId);
    const title = newTitle ?? before.title;
    const type = change.type?.toLowerCase() ?? before.type;
    if (title === before.title && type === before.type) {
      return {
        status: "changed" as const,
        page: (await selectPage(client, pageId, PAGE_FIELDS)) as Page,
      };
    }
    // A type that became inactive can stay.
    if (
      type !== before.type &&
      !(await isActiveType(client, workspaceId, type))
    ) {
      return INVALID_TYPE;
    }
    // The step of an agent is a version of its own, with the title that was there in front of it.
    const isAgent = actor.tokenId !== undefined;
    if (isAgent) await saveVersion(client, pageId, null, "before_agent");
    const page = { id: pageId, workspaceId };
    const { content } = before;
    await updateTitle(client, actor, page, { title, type, content });
    if (isAgent) await saveVersion(client, pageId, null, "agent");
    return {
      status: "changed" as const,
      page: await finish(client, workspaceId, placeId, pageId),
    };
  });
}
