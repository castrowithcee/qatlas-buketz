import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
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
import {
  PAGE_TITLE_MAX_LENGTH,
  checkContent,
  normalizePageTitle,
} from "./rules";

/** Every change names the version it is based on and adds a new one with its actor. */

export type PageRefusal =
  | { status: "invalid"; field: string; message: string }
  | { status: "too_large" };

const INVALID_TYPE: PageRefusal = {
  status: "invalid",
  field: "type",
  message: "Not an active page type of this workspace.",
};

/** Keys that are not set stay as they are. */
export type PageChange = { title?: string; type?: string; content?: string };

/** The normalized title, if one is given, or why title or content are refused. */
function checkInput({
  title: rawTitle,
  content,
}: PageChange): { status: "ok"; title?: string } | PageRefusal {
  const title =
    rawTitle === undefined ? undefined : normalizePageTitle(rawTitle);
  if (title === null) {
    return {
      status: "invalid",
      field: "title",
      message: `The title is empty, longer than ${PAGE_TITLE_MAX_LENGTH} characters or holds control characters.`,
    };
  }
  const checked = content === undefined ? "ok" : checkContent(content);
  if (checked === "too_large") return { status: "too_large" };
  if (checked === "not_storable") {
    return {
      status: "invalid",
      field: "content",
      message: "The content holds characters that cannot be stored.",
    };
  }
  return { status: "ok", title };
}

async function isActiveType(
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

async function insertVersion(
  client: PoolClient,
  actor: Actor,
  version: {
    pageId: string;
    workspaceId: string;
    number: number;
    title: string;
    type: string;
    content: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO page_version
       (page_id, workspace_id, number, title, type_id, content, created_by, created_by_token)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      version.pageId,
      version.workspaceId,
      version.number,
      version.title,
      version.type,
      version.content,
      actor.accountId,
      actor.tokenId ?? null,
    ],
  );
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
async function finish(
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
  | { status: "not_found" | "forbidden" | "archived" }
  | PageRefusal;

/** Creates a page with its first version at the end of its level. */
export async function createPage(
  actor: Actor,
  place: PagePlace,
  input: {
    title: string;
    type: string;
    content: string;
    parentId?: string | null;
  },
): Promise<CreatePageResult> {
  const checked = checkInput(input);
  if (checked.status !== "ok") return checked;
  const title = checked.title!;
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
    if (!open) return { status: "archived" as const };
    const parentId = input.parentId ?? null;
    if (parentId !== null && !(await isPageOf(client, place.id, parentId))) {
      return {
        status: "invalid" as const,
        field: "parentId",
        message: "Not a page of this place.",
      };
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
    await insertVersion(client, actor, {
      pageId: id,
      workspaceId,
      number: 1,
      title,
      type: input.type,
      content: input.content,
    });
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
  | PageRefusal
  | VersionConflict;

/**
 * Adds a version with what is given: title and type, or the content. Without an actual change
 * there is no new one.
 */
export async function changePage(
  actor: Actor,
  pageId: string,
  change: PageChange & { version: number },
): Promise<ChangePageResult> {
  const checked = checkInput(change);
  if (checked.status !== "ok") return checked;
  if (!UUID.test(pageId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    // Before the row lock, so that the page does not change its place underneath.
    await lockTreeOf(client, pageId);
    const access = await client.query<{
      workspaceId: string;
      placeId: string;
      kind: PagePlace["kind"];
    }>(
      `SELECT p.workspace_id AS "workspaceId", p.place_id AS "placeId", pl.kind
         FROM page p JOIN place pl ON pl.id = p.place_id WHERE p.id = $1`,
      [pageId],
    );
    if (!access.rows[0]) return { status: "not_found" as const };
    const { workspaceId, placeId, kind } = access.rows[0];
    if (
      !(await clientHasPlacePermission(client, kind, placeId, "project.edit"))
    ) {
      return { status: "forbidden" as const };
    }
    const conflict = await lockVersion(client, "page", pageId, change.version);
    if (conflict) return conflict;
    const current = await client.query<{
      title: string;
      type: string;
      content: string;
    }>(
      `SELECT p.title, p.type_id AS type, v.content
         FROM page p JOIN page_version v ON v.page_id = p.id AND v.number = p.version
        WHERE p.id = $1`,
      [pageId],
    );
    const before = current.rows[0]!;
    const title = checked.title ?? before.title;
    const type = change.type?.toLowerCase() ?? before.type;
    const content = change.content ?? before.content;
    if (
      title === before.title &&
      type === before.type &&
      content === before.content
    ) {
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
    const number = change.version + 1;
    await insertVersion(client, actor, {
      pageId,
      workspaceId,
      number,
      title,
      type,
      content,
    });
    await client.query(
      "UPDATE page SET title = $2, type_id = $3, version = $4 WHERE id = $1",
      [pageId, title, type, number],
    );
    return {
      status: "changed" as const,
      page: await finish(client, workspaceId, placeId, pageId),
    };
  });
}
