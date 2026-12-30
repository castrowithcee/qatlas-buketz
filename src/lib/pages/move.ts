import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { runAtEnd, withActingAccount } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { selectUnselectableFields } from "@/lib/fields/page-values";
import { lockFolderTree, recordCopies, recordMovedFiles } from "@/lib/files";
import { clientHasPlacePermission } from "@/lib/permissions";
import {
  checkTarget,
  compareReaders,
  lockPlaces,
  selectNewHistoryReaders,
  type PlaceReader,
  type TargetRefusal,
} from "@/lib/places/target";
import {
  NO_ENDING_SHARES,
  selectEndingShares,
  type EndingShares,
} from "@/lib/shares/ending";
import {
  NO_PUBLIC_CHANGE,
  selectPublicChange,
  type PublicChange,
} from "@/lib/shares/public-moving";
import { recordChange } from "@/lib/sync";
import {
  NO_FILES_PREVIEW,
  PAGES,
  prepareFiles,
  previewPageFiles,
  storeCopies,
  type PageFilesPreview,
} from "./copy-files";
import {
  NO_FILES,
  UNREAD,
  movePageFiles,
  withPages,
  type CopyRefusal,
  type FileOptions,
  type PageFiles,
  type PreparedFiles,
} from "./move-files";
import {
  PAGE_FIELDS,
  UUID,
  isPageOf,
  selectPage,
  type Page,
  type PagePlace,
} from "./read";
import { PAGE_MOVE_MAX_PAGES } from "./rules";
import { lockTreeOf, mayAddBelow, recordPage, refuseLeaving } from "./write";

/**
 * Moving a page, inside its place or with everything below it to another place of the workspace.
 * Neither adds a version: title, labels, values of fields and content stay. Both name the version they are based on and
 * say where the page shall be, so an outdated picture of the tree ends there or in a refusal.
 */

export type Source = {
  workspaceId: string;
  placeId: string;
  kind: PagePlace["kind"];
  parentId: string | null;
  position: string;
  version: number;
};

type AccessRefusal = { status: "not_found" | "forbidden" };
/** Only others may change the page, one below it, or what comes below the new parent. Never which of them. */
type Restricted = { status: "restricted" };

/** The page as it is under the lock of its tree, if the actor may edit it. */
export async function selectSource(
  client: PoolClient,
  pageId: string,
): Promise<({ status: "ok" } & Source) | AccessRefusal> {
  const { rows } = await client.query<Source>(
    `SELECT p.workspace_id AS "workspaceId", p.place_id AS "placeId", pl.kind,
            p.parent_id AS "parentId", p.position::text AS position, p.version
       FROM page p JOIN place pl ON pl.id = p.place_id WHERE p.id = $1`,
    [pageId],
  );
  const source = rows[0];
  if (!source) return { status: "not_found" };
  const editable = await clientHasPlacePermission(
    client,
    source.kind,
    source.placeId,
    "project.edit",
  );
  return editable ? { status: "ok", ...source } : { status: "forbidden" };
}

/** Where a page stands: below another one (null: at the top) and behind another (null: in front). */
export type PageStanding = { parentId: string | null; after: string | null };

async function selectStanding(
  client: PoolClient,
  pageId: string,
): Promise<PageStanding> {
  const { rows } = await client.query<PageStanding>(
    `SELECT p.parent_id AS "parentId",
            (SELECT o.id FROM page o
              WHERE o.place_id = p.place_id AND o.parent_id IS NOT DISTINCT FROM p.parent_id
                AND (o.position, o.id) < (p.position, p.id)
              ORDER BY o.position DESC, o.id DESC LIMIT 1) AS after
       FROM page p WHERE p.id = $1`,
    [pageId],
  );
  return rows[0]!;
}

/** The pages of one level, for positionBehind. */
const orderOf = (placeId: string, parentId: string | null) =>
  parentId === null
    ? {
        table: "page",
        ownerColumn: "place_id",
        ownerId: placeId,
        condition: "parent_id IS NULL",
      }
    : { table: "page", ownerColumn: "parent_id", ownerId: parentId };

export type MovePageResult =
  | { status: "moved"; page: Page; before: PageStanding }
  | AccessRefusal
  | Restricted
  | {
      status:
        | "unknown_parent"
        /** The parent is the page itself or below it. */
        | "cycle"
        | "invalid_after";
    }
  | VersionConflict;

/**
 * Puts a page under another page of its place (null: the top level) and to a position there: behind
 * the page named by after, at the front with null. Without after it goes to the end of a new level
 * and stays where it is in its own.
 */
export function movePage(
  actor: Actor,
  pageId: string,
  input: { version: number; parentId: string | null; after?: string | null },
): Promise<MovePageResult> {
  if (!UUID.test(pageId)) return Promise.resolve({ status: "not_found" });
  const id = pageId.toLowerCase();
  const parentId = input.parentId?.toLowerCase() ?? null;
  return withActingAccount(actor, async (client) => {
    await lockTreeOf(client, id);
    const source = await selectSource(client, id);
    if (source.status !== "ok") return source;
    const { rows: found } = await client.query<{ allowed: boolean }>(
      "SELECT app.may_move_page($1) AS allowed",
      [id],
    );
    if (!found[0]!.allowed) return { status: "restricted" as const };
    if (parentId !== source.parentId) await lockEditorGroups(client, [id]);
    const conflict = await lockVersion(client, "page", id, input.version);
    if (conflict) return conflict;
    if (parentId !== null) {
      if (!(await isPageOf(client, source.placeId, parentId))) {
        return { status: "unknown_parent" as const };
      }
      if (
        parentId !== source.parentId &&
        !(await mayAddBelow(client, parentId))
      ) {
        return { status: "restricted" as const };
      }
      const above = await client.query(
        `WITH RECURSIVE above (id) AS (
           SELECT $1::uuid
           UNION
           SELECT p.parent_id FROM above a JOIN page p ON p.id = a.id WHERE p.parent_id IS NOT NULL
         )
         SELECT 1 FROM above WHERE id = $2`,
        [parentId, id],
      );
      if (above.rows.length > 0) return { status: "cycle" as const };
    }
    const before = await selectStanding(client, id);
    const reparented = parentId !== source.parentId;
    let position: string | null = source.position;
    if (input.after !== undefined) {
      position = await positionBehind(
        client,
        orderOf(source.placeId, parentId),
        id,
        input.after?.toLowerCase() ?? null,
      );
      if (position === null) return { status: "invalid_after" as const };
    } else if (reparented) {
      position = await endOfLevel(client, source.placeId, parentId);
    }
    if (reparented || position !== source.position) {
      await client.query(
        "UPDATE page SET parent_id = $2, position = $3::numeric WHERE id = $1",
        [id, parentId, position],
      );
      // The parents too: whether they have subpages may have changed.
      const affected = reparented ? [id, source.parentId, parentId] : [id];
      const { rows } = await client.query<{ id: string; version: number }>(
        "SELECT id, version FROM page WHERE id = ANY ($1::uuid[])",
        [affected.filter((page) => page !== null)],
      );
      for (const page of rows) {
        await recordChange(client, {
          workspaceId: source.workspaceId,
          projectId: source.placeId,
          objectType: "page",
          objectId: page.id,
          kind: "upsert",
          version: page.version,
        });
      }
    }
    return {
      status: "moved" as const,
      page: (await selectPage(client, id, PAGE_FIELDS)) as Page,
      before,
    };
  });
}

export async function endOfLevel(
  client: PoolClient,
  placeId: string,
  parentId: string | null,
): Promise<string> {
  const level =
    parentId === null
      ? "place_id = $1 AND parent_id IS NULL"
      : "parent_id = $1";
  const { rows } = await client.query<{ position: string }>(
    `SELECT (COALESCE(max(position), 0) + 1)::text AS position FROM page WHERE ${level}`,
    [parentId ?? placeId],
  );
  return rows[0]!.position;
}

export type PageMoveTarget = PagePlace & { name: string };

/**
 * The other places of the workspace the page can move to: in use, and the actor may edit there.
 * Personal areas come first.
 */
export function listPageMoveTargets(
  actor: Actor,
  pageId: string,
): Promise<PageMoveTarget[]> {
  if (!UUID.test(pageId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<PageMoveTarget>(
      `SELECT pl.id, pl.kind, COALESCE(pr.name, ts.name, app.personal_name(pl.id)) AS name
         FROM page p JOIN place pl ON pl.workspace_id = p.workspace_id AND pl.id <> p.place_id
         LEFT JOIN project pr ON pr.id = pl.id AND pr.archived_at IS NULL
         LEFT JOIN teamspace ts ON ts.id = pl.id AND ts.archived_at IS NULL
         LEFT JOIN personal pe ON pe.id = pl.id
        WHERE p.id = $1 AND COALESCE(pr.id, ts.id, pe.id) IS NOT NULL
          AND pl.id IN (SELECT app.places_with_permission('project.edit'))
        ORDER BY pl.kind = 'personal' DESC, lower(COALESCE(pr.name, ts.name, app.personal_name(pl.id))), pl.id`,
      [pageId],
    );
    return rows;
  });
}

export type PlaceMoveRefusal =
  | AccessRefusal
  | Restricted
  /** One of the pages is restricted, and the actor does not manage its place. */
  | { status: "managers_only" }
  | TargetRefusal
  | { status: "archived" }
  | { status: "too_many_pages" };

type Transfer = {
  status: "ok";
  source: Source;
  /** The page and everything below it; empty when it lies in the target already. */
  ids: string[];
  pages: number;
  archived: boolean;
};

/** The page and everything below it, one more than may move when there are too many. */
export async function selectSubtree(
  client: PoolClient,
  pageId: string,
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `WITH RECURSIVE below (id) AS (
       SELECT $1::uuid
       UNION ALL
       SELECT c.id FROM below b JOIN page c ON c.parent_id = b.id
     )
     SELECT id FROM below LIMIT $2`,
    [pageId, PAGE_MOVE_MAX_PAGES + 1],
  );
  return rows.map(({ id }) => id);
}

/**
 * The groups that app.page_editor names for the pages, those below them and those that wait for one of them at the
 * top stay there until the transaction ends. Comes after the lock of the tree and before those of the places,
 * which whoever ends a group takes behind it.
 */
export async function lockEditorGroups(
  client: PoolClient,
  ids: string[],
): Promise<void> {
  await client.query("SELECT app.lock_page_editor_groups($1::uuid[])", [ids]);
}

/** Holds off writers of the content until the transaction ends. */
export async function lockPages(
  client: PoolClient,
  ids: string[],
): Promise<void> {
  await client.query(
    "SELECT 1 FROM page WHERE id = ANY ($1::uuid[]) ORDER BY id FOR UPDATE",
    [ids],
  );
}

/** What moving to the place would take along, or why it may not happen. Writes and locks nothing. */
async function selectTransfer(
  client: PoolClient,
  pageId: string,
  target: PagePlace,
): Promise<Transfer | PlaceMoveRefusal> {
  const source = await selectSource(client, pageId);
  if (source.status !== "ok") return source;
  const place = await checkTarget(client, source.workspaceId, target, [
    source.placeId,
  ]);
  if (place.status !== "ok") return place;
  const ids = await selectSubtree(client, pageId);
  if (ids.length > PAGE_MOVE_MAX_PAGES) return { status: "too_many_pages" };
  const stays = source.placeId === target.id.toLowerCase();
  const refusal = stays ? null : await refuseLeaving(client, ids);
  if (refusal) return refusal;
  return {
    status: "ok",
    source,
    ids: stays ? [] : ids,
    pages: ids.length,
    archived: !stays && place.archived,
  };
}

/**
 * Reads what the page and those below it show, and copies with copyLeft what stays, in front of a
 * transaction that moves them (FileOptions.prepared). Nothing for a move that will be refused, which
 * says why itself. Throws a ConversionError when there is no time for it.
 */
export async function preparePageMove(
  actor: Actor,
  pageId: string,
  target: PagePlace,
  /** Null for a preview. */
  version: number | null,
  copyLeft = false,
  known?: PreparedFiles,
): Promise<PreparedFiles | CopyRefusal> {
  if (!UUID.test(pageId)) return { read: [], copies: [], changes: [] };
  return prepareFiles(
    PAGES,
    actor,
    (fn) => withActingAccount(actor, fn),
    async (client) => {
      const transfer = await selectTransfer(client, pageId, target);
      if (transfer.status !== "ok" || transfer.archived) return null;
      const { ids: pages, source } = transfer;
      const isCurrent = version === null || version === source.version;
      return isCurrent && pages.length > 0
        ? { from: source.placeId, pages }
        : null;
    },
    copyLeft ? target : null,
    known,
  );
}

export type PageMovePreview =
  | {
      status: "ok";
      /** The page and everything below it. */
      pages: number;
      /** Who sees the target but not the place the page is in now. */
      newReaders: PlaceReader[];
      /** Who sees the place the page is in now but not the target. */
      losingReaders: PlaceReader[];
      /** Who sees the history and the earlier versions of the pages for the first time then. */
      newHistoryReaders: PlaceReader[];
      /** Of the files that lie where the pages are now. */
      files: PageFilesPreview;
      /** They do not come back with the pages. */
      endingShares: EndingShares;
      publicChange: PublicChange;
      /** Fields of the project they leave whose values they keep, although nobody can choose one there. */
      unselectableFields: { id: string; name: string }[];
    }
  | PlaceMoveRefusal;

export type PlaceMovePreview =
  | (Extract<PageMovePreview, { status: "ok" }> & {
      /** Whether somebody who sees the page now would not see it there. */
      losesAccess: boolean;
    })
  | PlaceMoveRefusal;

/** What moving the page to the place would do. Refused like the move, changes nothing. */
export async function previewPageMove(
  actor: Actor,
  pageId: string,
  target: PagePlace,
  /** Below which page of the target, else at its top. */
  parentId: string | null = null,
): Promise<PlaceMovePreview> {
  if (!UUID.test(pageId)) return { status: "not_found" };
  const select = ({ read }: PreparedFiles) =>
    withActingAccount(actor, async (client) => {
      const transfer = await selectTransfer(client, pageId, target);
      if (transfer.status !== "ok") return transfer;
      if (transfer.archived) return { status: "archived" as const };
      if (!(await mayAddBelow(client, parentId))) {
        return { status: "restricted" as const };
      }
      const { ids, pages, source } = transfer;
      if (ids.length === 0) {
        return {
          status: "ok" as const,
          pages,
          newReaders: [],
          losingReaders: [],
          newHistoryReaders: [],
          losesAccess: false,
          files: NO_FILES_PREVIEW,
          endingShares: NO_ENDING_SHARES,
          publicChange: NO_PUBLIC_CHANGE,
          unselectableFields: [],
        };
      }
      const files = await previewPageFiles(client, ids, source.placeId, read);
      if (!files) return UNREAD;
      const readers = await compareReaders(client, source.placeId, target.id);
      const newHistoryReaders = await selectNewHistoryReaders(
        client,
        source.placeId,
        target.id,
      );
      const endingShares = await selectEndingShares(client, [pageId], ids);
      return {
        status: "ok" as const,
        pages,
        ...readers,
        newHistoryReaders,
        losesAccess: readers.losingReaders.length > 0 || endingShares.total > 0,
        files,
        endingShares,
        publicChange: await selectPublicChange(client, [pageId], ids, {
          placeId: target.id,
          parentId,
        }),
        unselectableFields: await selectUnselectableFields(
          client,
          ids,
          target.id,
        ),
      };
    });
  return (await withPages(
    actor,
    undefined,
    () => preparePageMove(actor, pageId, target, null),
    select,
  )) as PlaceMovePreview;
}

export type MovePageToPlaceResult =
  | { status: "moved"; page: Page; before: PageStanding; files: PageFiles }
  | { status: "unknown_parent" | "invalid_after" }
  | PlaceMoveRefusal
  | CopyRefusal
  | VersionConflict;

/**
 * Moves a page with everything below it and all versions to another place, all or nothing: to the
 * end of its top level, or below the page and behind the one that `to` names, as in movePage.
 * Needs project.edit in both places, and project.manage in the old one while a page of them is
 * restricted or when they go into or out of a personal area. In its own place nothing changes. The
 * files that nothing else uses go along, the others only as copies with copyLeft. Throws a
 * ConversionError when there is no time to read the pages.
 */
export function movePageToPlace(
  actor: Actor,
  pageId: string,
  target: PagePlace,
  version: number,
  to: { parentId: string | null; after?: string | null } = { parentId: null },
  options: FileOptions = {},
): Promise<MovePageToPlaceResult> {
  if (!UUID.test(pageId)) return Promise.resolve({ status: "not_found" });
  const id = pageId.toLowerCase();
  return withPages(
    actor,
    options.prepared,
    (known) =>
      preparePageMove(actor, id, target, version, options.copyLeft, known),
    (prepared) =>
      move(actor, id, target, version, to, { ...options, prepared }),
  );
}

function move(
  actor: Actor,
  id: string,
  target: PagePlace,
  version: number,
  to: { parentId: string | null; after?: string | null },
  { prepared, only, copyLeft }: FileOptions & { prepared: PreparedFiles },
): Promise<MovePageToPlaceResult | typeof UNREAD> {
  const parentId = to.parentId?.toLowerCase() ?? null;
  return withActingAccount(actor, async (client) => {
    await lockTreeOf(client, id);
    const transfer = await selectTransfer(client, id, target);
    if (transfer.status !== "ok") return transfer;
    const { source, ids } = transfer;
    let isOpen = true;
    if (ids.length > 0) {
      if (only?.some(({ folderId }) => folderId !== null)) {
        await lockFolderTree(client, source.workspaceId);
      }
      await lockEditorGroups(client, [id]);
      await lockPlaces(client, [source.placeId, target.id]);
      const { rows } = await client.query<{ open: boolean }>(
        "SELECT app.place_is_open($1) AS open",
        [target.id],
      );
      isOpen = rows[0]!.open;
      await lockPages(client, ids);
    }
    const conflict = await lockVersion(client, "page", id, version);
    if (conflict) return conflict;
    if (!isOpen) return { status: "archived" as const };
    const before = await selectStanding(client, id);
    let files = NO_FILES;
    if (ids.length > 0) {
      if (parentId !== null && !(await isPageOf(client, target.id, parentId))) {
        return { status: "unknown_parent" as const };
      }
      if (!(await mayAddBelow(client, parentId))) {
        return { status: "restricted" as const };
      }
      const position =
        to.after === undefined
          ? await endOfLevel(client, target.id, parentId)
          : await positionBehind(
              client,
              orderOf(target.id, parentId),
              id,
              to.after?.toLowerCase() ?? null,
            );
      if (position === null) return { status: "invalid_after" as const };
      const found = await movePageFiles(
        client,
        ids,
        source.placeId,
        target.id,
        prepared.read,
        only,
      );
      if (!found) return UNREAD;
      files = found;
      await client.query("SELECT app.detach_trashed_subpages($1)", [ids]);
      // One statement: parent and subpages are compared when all rows have their new place.
      const moved = await client.query<{ id: string; version: number }>(
        `UPDATE page SET place_id = $2,
                         parent_id = CASE WHEN id = $3 THEN $5::uuid ELSE parent_id END,
                         position = CASE WHEN id = $3 THEN $4::numeric ELSE position END
          WHERE id = ANY ($1::uuid[])
          RETURNING id, version`,
        [ids, target.id, id, position, parentId],
      );
      if (moved.rows.length !== ids.length) {
        throw new Error("Not every page of the subtree was moved");
      }
      if (copyLeft && files.left.length > 0) {
        files.copied = await storeCopies(
          PAGES,
          client,
          actor,
          target.id,
          ids,
          files,
          prepared,
        );
      }
      if (parentId !== null) {
        await recordPage(client, source.workspaceId, target.id, parentId);
      }
      await recordMove(client, source, target.id, moved.rows);
      await recordMovedFiles(client, files.moving, source.placeId, target.id);
      await recordCopies(client, files.copied);
    }
    return {
      status: "moved" as const,
      page: (await selectPage(client, id, PAGE_FIELDS)) as Page,
      before,
      files,
    };
  });
}

/**
 * Deleted at the old place and new at the other, so its members learn nothing about where the pages
 * went. Call it last, before that of the files.
 */
export async function recordMove(
  client: PoolClient,
  source: Pick<Source, "workspaceId" | "placeId" | "parentId">,
  targetId: string,
  pages: { id: string; version: number }[],
): Promise<void> {
  if (source.parentId !== null) {
    await recordPage(
      client,
      source.workspaceId,
      source.placeId,
      source.parentId,
    );
  }
  await runAtEnd(client, async () => {
    for (const [placeId, kind] of [
      [source.placeId, "delete"],
      [targetId, "upsert"],
    ]) {
      await client.query(
        `SELECT app.record_change($1, $2, 'page', t.id, $3, t.version)
           FROM unnest($4::uuid[], $5::integer[]) AS t (id, version)`,
        [
          source.workspaceId,
          placeId,
          kind,
          pages.map(({ id }) => id),
          pages.map(({ version }) => version),
        ],
      );
    }
  });
}
