import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { areActive } from "@/lib/catalogs";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { bringPageValues, checkPageValues } from "@/lib/fields/page-values";
import {
  writeFieldValues,
  type CheckedFieldValues,
  type FieldValues,
} from "@/lib/fields/values";
import { withoutMentions } from "@/lib/notifications/text-mentions";
import { clientHasPlacePermission } from "@/lib/permissions";
import { recordChange } from "@/lib/sync";
import {
  PAGE_FIELD_VALUES,
  PAGE_FIELDS,
  PAGE_LABEL_IDS,
  UUID,
  isPageOf,
  labelsSql,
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
import { labelsWithType } from "./page-types";
import { PAGE_TITLE_MAX_LENGTH, normalizePageTitle } from "./rules";
import { saveVersion } from "./version-save";

/**
 * Title, labels and values of custom fields of a page. Every change names the version it is based on and adds a new one with
 * its actor. The content has revisions of its own, see content-write.ts.
 */

export type PageRefusal = Extract<ContentRefusal, { status: "invalid" }>;

const INVALID_TYPE: PageRefusal = {
  status: "invalid",
  field: "type",
  message: "Not an active page type of this workspace.",
};

const INVALID_LABELS: PageRefusal = {
  status: "invalid",
  field: "labels",
  message: "Only active labels of this workspace.",
};

export const INVALID_TITLE: PageRefusal = {
  status: "invalid",
  field: "title",
  message: `The title is empty, longer than ${PAGE_TITLE_MAX_LENGTH} characters or holds control characters.`,
};

const distinct = (ids: string[]) => [
  ...new Set(ids.map((id) => id.toLowerCase())),
];

/** Gives the page exactly these labels. */
async function setLabels(
  client: PoolClient,
  page: PageRow,
  labels: string[],
): Promise<void> {
  await client.query(
    "DELETE FROM page_label WHERE page_id = $1 AND label_id <> ALL ($2::uuid[])",
    [page.id, labels],
  );
  await client.query(
    `INSERT INTO page_label (page_id, workspace_id, label_id)
     SELECT $1::uuid, $2::uuid, unnest($3::uuid[]) ON CONFLICT DO NOTHING`,
    [page.id, page.workspaceId, labels],
  );
}

/**
 * Adds the entry that names who set title, labels and values, which the page then refers to, with those
 * the page has now. Needs the lock of the page. Versions with content come from version-save.ts.
 */
async function insertTitle(
  client: PoolClient,
  actor: Actor,
  version: {
    pageId: string;
    workspaceId: string;
    title: string;
    /** Only of a page that still has its content as Markdown. */
    content: string | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO page_version
       (page_id, workspace_id, number, title, label_ids, field_values, content, created_by, created_by_token)
     VALUES ($1, $2, app.next_page_version($1), $3,
             ARRAY(SELECT x.label_id FROM page_label x WHERE x.page_id = $1 ORDER BY 1),
             app.page_field_values($1), $4, $5, $6)`,
    [
      version.pageId,
      version.workspaceId,
      version.title,
      version.content,
      actor.accountId,
      actor.tokenId ?? null,
    ],
  );
}

export type PageTitle = {
  title: string;
  /** In the order of the catalog. */
  labels: string[];
  customFields: FieldValues;
  /** The text of a page that still has its content as Markdown. */
  content: string | null;
};

export async function selectTitle(
  client: PoolClient,
  pageId: string,
): Promise<PageTitle> {
  const { rows } = await client.query<PageTitle>(
    `SELECT p.title, ${labelsSql(PAGE_LABEL_IDS)} AS labels,
            ${PAGE_FIELD_VALUES} AS "customFields",
            CASE WHEN h.state_revision IS NULL THEN v.content END AS content
       FROM page p JOIN page_head h ON h.page_id = p.id
       LEFT JOIN page_version v ON v.page_id = p.id AND v.number = p.title_version
      WHERE p.id = $1`,
    [pageId],
  );
  return rows[0]!;
}

/** Gives the page title, labels and values with a new version of it. Needs the lock of its row. */
export async function updateTitle(
  client: PoolClient,
  actor: Actor,
  page: PageRow,
  /** Without labels it keeps those it has, and the values are only those that change. */
  {
    title,
    labels,
    values = [],
    content,
  }: Pick<PageTitle, "title" | "content"> & {
    labels?: string[];
    values?: CheckedFieldValues;
  },
): Promise<void> {
  const { id, workspaceId } = page;
  if (labels) await setLabels(client, page, labels);
  await writeFieldValues(
    client,
    workspaceId,
    { column: "page_id", id },
    values,
  );
  await insertTitle(client, actor, { pageId: id, workspaceId, title, content });
  await client.query(
    "UPDATE page SET title = $2, version = version + 1 WHERE id = $1",
    [id, title],
  );
  // With its text the entry is a version already.
  if (content === null) await saveSoon(client, id.toLowerCase());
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
    /** Of the new page, when others name it already. Never one that a client chose. */
    id?: string;
    title: string;
    labels?: string[];
    /** Deprecated, see page-types.ts. Counts only without labels. */
    type?: string | null;
    /** By id of the field, see listPageFields. */
    customFields?: Record<string, unknown>;
    /** Those of another page: what a page here cannot have is left out. */
    copiedFields?: FieldValues;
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
    const labels =
      input.labels || input.type === undefined
        ? distinct(input.labels ?? [])
        : await labelsWithType(client, workspaceId, [], input.type);
    if (!labels) return INVALID_TYPE;
    if (!(await areActive(client, "labels", workspaceId, labels))) {
      return INVALID_LABELS;
    }
    const at = { workspaceId, placeId: place.id };
    const checked = await checkPageValues(client, at, input.customFields, {});
    if (checked.status !== "ok") return checked;
    const values = [
      ...checked.changes,
      ...(await bringPageValues(client, at, input.copiedFields ?? {}, {})),
    ];
    const id = input.id ?? randomUUID();
    // The lock of the tree keeps two new pages of a level apart.
    const level =
      parentId === null
        ? "place_id = $3 AND parent_id IS NULL"
        : "parent_id = $4";
    await client.query(
      `INSERT INTO page
         (id, workspace_id, place_id, parent_id, position, title, created_by, created_by_token)
       SELECT $1::uuid, $2::uuid, $3::uuid, $4::uuid, COALESCE(max(position), 0) + 1,
              $5::text, $6::uuid, $7::uuid
         FROM page WHERE ${level}`,
      [
        id,
        workspaceId,
        place.id,
        parentId,
        title,
        actor.accountId,
        actor.tokenId ?? null,
      ],
    );
    if (labels.length > 0) await setLabels(client, { id, workspaceId }, labels);
    await writeFieldValues(
      client,
      workspaceId,
      { column: "page_id", id },
      values,
    );
    await insertTitle(client, actor, {
      ...{ pageId: id, workspaceId, title, content: null },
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
 * Adds a version with the title, the labels, values of fields or all of them. What is not given stays as it is, and
 * without an actual change there is no new version. The labels replace those of before.
 */
export async function changePage(
  actor: Actor,
  pageId: string,
  change: {
    version: number;
    title?: string;
    labels?: string[];
    /** Deprecated, see page-types.ts. Counts only without labels. */
    type?: string | null;
    /** New values by id of the field, null empties it. */
    customFields?: Record<string, unknown>;
  },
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
    const wanted =
      change.labels || change.type === undefined
        ? (change.labels ?? before.labels)
        : await labelsWithType(client, workspaceId, before.labels, change.type);
    if (!wanted) return INVALID_TYPE;
    const labels = distinct(wanted);
    const added = labels.filter((id) => !before.labels.includes(id));
    const isRelabeled =
      added.length > 0 || labels.length !== before.labels.length;
    const checked = await checkPageValues(
      client,
      { workspaceId, placeId, pageId },
      change.customFields,
      before.customFields,
    );
    if (checked.status !== "ok") return checked;
    const { changes: values } = checked;
    if (title === before.title && !isRelabeled && values.length === 0) {
      return {
        status: "changed" as const,
        page: (await selectPage(client, pageId, PAGE_FIELDS)) as Page,
      };
    }
    // Those that became inactive can stay.
    if (!(await areActive(client, "labels", workspaceId, added))) {
      return INVALID_LABELS;
    }
    // The step of an agent is a version of its own, with the title that was there in front of it.
    const isAgent = actor.tokenId !== undefined;
    if (isAgent) await saveVersion(client, pageId, null, "before_agent");
    const page = { id: pageId, workspaceId };
    const { content } = before;
    await updateTitle(client, actor, page, {
      ...{ title, content },
      labels: isRelabeled ? labels : undefined,
      values,
    });
    if (isAgent) await saveVersion(client, pageId, null, "agent");
    return {
      status: "changed" as const,
      page: await finish(client, workspaceId, placeId, pageId),
    };
  });
}
