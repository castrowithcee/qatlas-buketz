import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { query, runAtEnd, withActingAccount, withTransaction } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { selectUnselectableFields } from "@/lib/fields/page-values";
import type { FieldValues } from "@/lib/fields/values";
import { recordCopies, recordMovedFiles } from "@/lib/files";
import { clientHasPlacePermission } from "@/lib/permissions";
import {
  checkTarget,
  compareReaders,
  lockPlaces,
  selectNewHistoryReaders,
} from "@/lib/places/target";
import { NO_ENDING_SHARES, selectEndingShares } from "@/lib/shares/ending";
import { selectPublicReturn } from "@/lib/shares/public-moving";
import { recordChange } from "@/lib/sync";
import {
  entryActor,
  instant,
  micros,
  restorableDay,
  restorableUntil,
  utcDate,
  utcDayKey,
  type EntryActor,
} from "@/lib/tasks/sql";
import { checkEditable } from "./content-write";
import { followSoon } from "./content-sql";
import {
  endOfLevel,
  lockEditorGroups,
  lockPages,
  type PageMovePreview,
  type PlaceMoveRefusal,
} from "./move";
import {
  NO_FILES_PREVIEW,
  PAGES,
  prepareFiles,
  previewPageFiles,
  storeCopies,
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
import { typeSql } from "./page-types";
import {
  PAGE_FIELD_VALUES,
  PAGE_FIELDS,
  PAGE_LABEL_IDS,
  UUID,
  labelsSql,
  selectPage,
  type Page,
  type PagePlace,
} from "./read";
import { PAGE_MOVE_MAX_PAGES } from "./rules";
import { lockTreeOf, mayChangeAll, recordPage, refuseLeaving } from "./write";

/**
 * The trash for pages. The database hides a deleted page from everybody and everything, only the
 * operations here reach it, and only with project.edit in its place. When the time its workspace
 * keeps the trash is over (app.trash_until), the worker deletes it for good.
 *
 * Deleting takes all subpages along, and restoring brings back what one deletion took. What had
 * been deleted before stays in the trash.
 */

/** Opens the trash for the queries in fn. Others may follow in the same transaction. */
async function withTrash<T>(
  client: PoolClient,
  fn: () => Promise<T>,
): Promise<T> {
  const open = (value: "on" | "off") =>
    client.query("SELECT set_config('buketz.page_trash', $1, true)", [value]);
  await open("on");
  const result = await fn();
  await open("off");
  return result;
}

export type TrashedPage = {
  id: string;
  title: string;
  /** In the order of the catalog, inactive ones too. */
  labels: string[];
  /** Deprecated, see page-types.ts. */
  type: string;
  customFields: FieldValues;
  /** Null without project.history, like deletedBy. */
  deletedAt: string | null;
  /** Calendar date in UTC. */
  deletedOn: string;
  deletedBy: EntryActor | null;
  /** Null while nothing ends it. Without project.history only its day, at 00:00 UTC. */
  restorableUntil: string | null;
  /** The page whose deletion took this one along. Null when it is not in the trash any more. */
  deletedWith: string | null;
  version: number;
};
const SEES =
  "p.place_id IN (SELECT app.places_with_permission('project.history'))";
const forHistory = (value: string) => `CASE WHEN ${SEES} THEN ${value} END`;
const COLUMNS = `p.id, p.title, ${labelsSql(PAGE_LABEL_IDS)} AS labels,
  ${typeSql("p.workspace_id", PAGE_LABEL_IDS)} AS type,
  ${PAGE_FIELD_VALUES} AS "customFields",
  ${forHistory(instant("p.deleted_at"))} AS "deletedAt",
  ${utcDate("p.deleted_at")} AS "deletedOn",
  ${forHistory(entryActor("p", "deleted_by", "deleted_token_name"))} AS "deletedBy",
  CASE WHEN ${SEES} THEN ${restorableUntil("p.workspace_id", "p.deleted_at")}
       ELSE ${restorableDay("p.workspace_id", "p.deleted_at")} END AS "restorableUntil",
  (SELECT w.id FROM page w
    WHERE w.id = p.deleted_with AND w.id <> p.id AND w.deleted_at IS NOT NULL) AS "deletedWith",
  p.version`;

/**
 * The time of the deletion and the id of the last page of a part: in microseconds with
 * project.history in the place, else only its day.
 */
export type PageTrashCursor = { key: string; id: string };
export type ListPageTrashResult =
  | { status: "ok"; items: TrashedPage[]; next: PageTrashCursor | null }
  | { status: "not_found" | "forbidden" };

/** The deleted pages of a place that can still be restored, the last deleted one first. */
export function listTrashedPages(
  actor: Actor,
  place: PagePlace,
  input: { limit: number; after: PageTrashCursor | null },
): Promise<ListPageTrashResult> {
  return withActingAccount(actor, async (client) => {
    const may = (
      permission: "project.view" | "project.edit" | "project.history",
    ) => clientHasPlacePermission(client, place.kind, place.id, permission);
    if (!(await may("project.view"))) return { status: "not_found" as const };
    if (!(await may("project.edit"))) return { status: "forbidden" as const };
    const key = (await may("project.history"))
      ? micros("p.deleted_at")
      : utcDayKey("p.deleted_at");
    const { rows } = await withTrash(client, () =>
      client.query<{ key: string; json: TrashedPage }>(
        `SELECT ${key}::text AS key,
                (SELECT row_to_json(f) FROM (SELECT ${COLUMNS}) f) AS json
           FROM page p
          WHERE p.place_id = $1 AND p.deleted_at IS NOT NULL
            AND ($2::bigint IS NULL OR (${key}, p.id) < ($2::bigint, $3::uuid))
          ORDER BY ${key} DESC, p.id DESC
          LIMIT $4`,
        [
          place.id,
          input.after?.key ?? null,
          input.after?.id ?? null,
          input.limit + 1,
        ],
      ),
    );
    const items = rows.slice(0, input.limit);
    const last = items.at(-1);
    return {
      status: "ok" as const,
      items: items.map(({ json }) => json),
      next:
        last && rows.length > input.limit
          ? { key: last.key, id: last.json.id }
          : null,
    };
  });
}

/** A deleted page of the place that can still be restored. Null also without project.edit there. */
export function getTrashedPage(
  actor: Actor,
  place: PagePlace,
  pageId: string,
): Promise<TrashedPage | null> {
  if (!UUID.test(place.id) || !UUID.test(pageId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const { kind, id } = place;
    if (!(await clientHasPlacePermission(client, kind, id, "project.edit"))) {
      return null;
    }
    const { rows } = await withTrash(client, () =>
      client.query<TrashedPage>(
        `SELECT ${COLUMNS} FROM page p
          WHERE p.place_id = $1 AND p.id = $2 AND p.deleted_at IS NOT NULL`,
        [id, pageId],
      ),
    );
    return rows[0] ?? null;
  });
}

type DeletionRefusal = {
  /** restricted: only others may change the page or one below it. */
  status: "not_found" | "forbidden" | "restricted" | "too_many_pages";
};

/** The page and everything below it that is not in the trash already. */
async function selectDeletion(
  client: PoolClient,
  pageId: string,
): Promise<
  | { status: "ok"; workspaceId: string; placeId: string; ids: string[] }
  | DeletionRefusal
> {
  const access = await checkEditable(client, pageId);
  if (access.status !== "ok") return access;
  const { rows } = await client.query<{ id: string }>(
    `WITH RECURSIVE below (id) AS (
       SELECT $1::uuid
       UNION ALL
       SELECT c.id FROM below b JOIN page c ON c.parent_id = b.id
     )
     SELECT id FROM below LIMIT $2`,
    [pageId, PAGE_MOVE_MAX_PAGES + 1],
  );
  if (rows.length > PAGE_MOVE_MAX_PAGES) return { status: "too_many_pages" };
  const ids = rows.map(({ id }) => id);
  if (!(await mayChangeAll(client, ids))) return { status: "restricted" };
  return { ...access, ids };
}

/** What deleting the page would take along. Refused like the deletion, changes nothing. */
export function previewPageDeletion(
  actor: Actor,
  pageId: string,
): Promise<
  | { status: "ok"; subpages: number; restorableUntil: string | null }
  | DeletionRefusal
> {
  if (!UUID.test(pageId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    const found = await selectDeletion(client, pageId.toLowerCase());
    if (found.status !== "ok") return found;
    const { rows } = await client.query<{ until: string | null }>(
      `SELECT ${restorableUntil("$1", "now()")} AS until`,
      [found.workspaceId],
    );
    return {
      status: "ok" as const,
      subpages: found.ids.length - 1,
      restorableUntil: rows[0]!.until,
    };
  });
}

/** One entry per page in the changes of the workspace. Call it last. */
async function recordPages(
  client: PoolClient,
  workspaceId: string,
  placeId: string,
  kind: "upsert" | "delete",
  pages: { id: string; version: number }[],
): Promise<void> {
  await runAtEnd(client, async () => {
    await client.query(
      `SELECT app.record_change($1, $2, 'page', t.id, $3, t.version)
         FROM unnest($4::uuid[], $5::integer[]) AS t (id, version)`,
      [
        workspaceId,
        placeId,
        kind,
        pages.map(({ id }) => id),
        pages.map(({ version }) => version),
      ],
    );
  });
}

function expectAll(result: { rowCount: number | null }, ids: string[]): void {
  if (result.rowCount !== ids.length) {
    throw new Error("Not every page of the subtree was changed");
  }
}

export type DeletePageResult =
  | { status: "deleted"; page: TrashedPage; subpages: number }
  | DeletionRefusal
  | VersionConflict;

/** Puts a page with all its subpages into the trash of its place. Needs project.edit there. */
export function deletePage(
  actor: Actor,
  pageId: string,
  version: number,
): Promise<DeletePageResult> {
  if (!UUID.test(pageId)) return Promise.resolve({ status: "not_found" });
  const id = pageId.toLowerCase();
  return withActingAccount(actor, async (client) => {
    await lockTreeOf(client, id);
    const found = await selectDeletion(client, id);
    if (found.status !== "ok") return found;
    const { workspaceId, placeId, ids } = found;
    await lockPages(client, ids);
    const conflict = await lockVersion(client, "page", id, version);
    if (conflict) return conflict;
    const { rows } = await client.query<{ parentId: string | null }>(
      `SELECT parent_id AS "parentId" FROM page WHERE id = $1`,
      [id],
    );
    const { parentId } = rows[0]!;
    const trashed = await withTrash(client, async () => {
      // One time for all of them, so that they also leave the trash together.
      expectAll(
        await client.query(
          `UPDATE page SET deleted_at = (SELECT clock_timestamp()), deleted_with = $2
            WHERE id = ANY ($1::uuid[])`,
          [ids, id],
        ),
        ids,
      );
      return (
        await client.query<TrashedPage>(
          `SELECT ${COLUMNS} FROM page p WHERE p.id = ANY ($1::uuid[])`,
          [ids],
        )
      ).rows;
    });
    // Whether the parent has subpages may have changed.
    if (parentId !== null) {
      await recordPage(client, workspaceId, placeId, parentId);
    }
    await recordPages(client, workspaceId, placeId, "delete", trashed);
    return {
      status: "deleted" as const,
      page: trashed.find((page) => page.id === id)!,
      subpages: ids.length - 1,
    };
  });
}

type Trashed = {
  workspaceId: string;
  placeId: string;
  parentId: string | null;
  position: string;
  deletedWith: string;
  version: number;
};

/** A page in the trash of a place in which the actor may edit. Needs the open trash. */
async function selectTrashed(
  client: PoolClient,
  pageId: string,
): Promise<Trashed | undefined> {
  const { rows } = await client.query<Trashed>(
    `SELECT workspace_id AS "workspaceId", place_id AS "placeId", parent_id AS "parentId",
            position::text AS position, deleted_with AS "deletedWith", version
       FROM page WHERE id = $1 AND deleted_at IS NOT NULL`,
    [pageId],
  );
  return rows[0];
}

/** The page and the subpages that the same deletion took. Needs the open trash. */
async function selectDeletedTogether(
  client: PoolClient,
  pageId: string,
  deletedWith: string,
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `WITH RECURSIVE below (id) AS (
       SELECT $1::uuid
       UNION ALL
       SELECT c.id FROM below b JOIN page c ON c.parent_id = b.id
        WHERE c.deleted_at IS NOT NULL AND c.deleted_with = $2
     )
     SELECT id FROM below`,
    [pageId, deletedWith],
  );
  return rows.map(({ id }) => id);
}

/** Like preparePageMove, for a page in the trash and those that come back with it. */
export async function preparePageRestoration(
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
    (fn) =>
      withActingAccount(actor, (client) => withTrash(client, () => fn(client))),
    async (client) => {
      const found = await selectTrashed(client, pageId);
      if (!found || found.placeId === target.id.toLowerCase()) return null;
      if (version !== null && version !== found.version) return null;
      const place = await checkTarget(client, found.workspaceId, target, [
        found.placeId,
      ]);
      if (place.status !== "ok" || place.archived) return null;
      const { placeId: from, deletedWith } = found;
      const pages = await selectDeletedTogether(client, pageId, deletedWith);
      return (await refuseLeaving(client, pages)) ? null : { from, pages };
    },
    copyLeft ? target : null,
    known,
  );
}

export type RestorePageResult =
  | {
      status: "restored";
      page: Page;
      /** Only another place concerns them. */
      files: PageFiles;
    }
  /** Also for a page that is not in the trash, or no longer. */
  | PlaceMoveRefusal
  | CopyRefusal
  | VersionConflict;

/**
 * Takes a page out of the trash, with the subpages that were deleted together with it. Without a
 * target or with its own place it returns where it was; a page whose parent is still in the trash
 * stands at the top until that one comes back. Another place is like a move there, with the same rights,
 * and it goes to the end of the top pages. The files that nothing else uses go along then, the
 * others only as copies with copyLeft. Throws a ConversionError when there is no time to read the
 * pages.
 */
export function restorePage(
  actor: Actor,
  pageId: string,
  version: number,
  target?: PagePlace,
  options: Pick<FileOptions, "copyLeft" | "prepared"> = {},
): Promise<RestorePageResult> {
  if (!UUID.test(pageId)) return Promise.resolve({ status: "not_found" });
  const id = pageId.toLowerCase();
  const { copyLeft, prepared } = options;
  return withPages(
    actor,
    prepared,
    async (known) =>
      target
        ? preparePageRestoration(actor, id, target, version, copyLeft, known)
        : // Where it was, no file changes its place.
          known,
    (prepared) => restore(actor, id, version, target, { copyLeft, prepared }),
  );
}

function restore(
  actor: Actor,
  id: string,
  version: number,
  target: PagePlace | undefined,
  { copyLeft, prepared }: FileOptions & { prepared: PreparedFiles },
): Promise<RestorePageResult | typeof UNREAD> {
  return withActingAccount(actor, async (client) => {
    const restored = await withTrash(client, async () => {
      const before = await selectTrashed(client, id);
      if (!before) return { status: "not_found" as const };
      await client.query("SELECT app.lock_page_tree($1)", [before.workspaceId]);
      // Somebody else may have restored it in the meantime.
      const found = await selectTrashed(client, id);
      if (!found) return { status: "not_found" as const };
      const targetId = target?.id.toLowerCase() ?? found.placeId;
      const moves = targetId !== found.placeId;
      const ids = await selectDeletedTogether(client, id, found.deletedWith);
      await lockEditorGroups(client, [id]);
      if (moves) {
        const place = await checkTarget(client, found.workspaceId, target!, [
          found.placeId,
        ]);
        if (place.status !== "ok") return place;
        await lockPlaces(client, [found.placeId, targetId]);
        const open = await client.query<{ open: boolean }>(
          "SELECT app.place_is_open($1) AS open",
          [targetId],
        );
        if (!open.rows[0]!.open) return { status: "archived" as const };
        const refusal = await refuseLeaving(client, ids);
        if (refusal) return refusal;
      }
      await lockPages(client, ids);
      const conflict = await lockVersion(client, "page", id, version);
      if (conflict) return conflict;
      let detached = false;
      if (!moves && found.parentId !== null) {
        const live = await client.query(
          "SELECT 1 FROM page WHERE id = $1 AND deleted_at IS NULL",
          [found.parentId],
        );
        detached = live.rows.length === 0;
      }
      const position = moves
        ? await endOfLevel(client, targetId, null)
        : found.position;
      const files = moves
        ? await movePageFiles(
            client,
            ids,
            found.placeId,
            targetId,
            prepared.read,
          )
        : NO_FILES;
      if (!files) return UNREAD;
      if (moves) {
        await client.query("SELECT app.detach_trashed_subpages($1)", [ids]);
      }
      expectAll(
        await client.query(
          `UPDATE page
              SET deleted_at = NULL, deleted_with = NULL, place_id = $3,
                  parent_id = CASE WHEN id = $2 AND $4 THEN NULL ELSE parent_id END,
                  restore_parent_id = CASE WHEN $5 THEN NULL
                                           WHEN id = $2 AND $6 THEN parent_id
                                           ELSE restore_parent_id END,
                  position = CASE WHEN id = $2 THEN $7::numeric ELSE position END
            WHERE id = ANY ($1::uuid[])`,
          [ids, id, targetId, moves || detached, moves, detached, position],
        ),
        ids,
      );
      const parentId = moves || detached ? null : found.parentId;
      return {
        status: "ok" as const,
        workspaceId: found.workspaceId,
        placeId: targetId,
        from: found.placeId,
        parentId,
        ids,
        detached,
        files,
      };
    });
    if (restored.status !== "ok") return restored;
    const { workspaceId, placeId, parentId, ids, detached, files } = restored;
    const reattached = await reattach(client, ids);
    // A detached page keeps its position for the way back, and one that is restricted to others all the same.
    if (
      !detached &&
      !reattached.includes(id) &&
      (await mayChangeAll(client, [id]))
    ) {
      await separate(client, placeId, parentId, id);
    }
    if (copyLeft && files.left.length > 0) {
      files.copied = await storeCopies(
        PAGES,
        client,
        actor,
        placeId,
        ids,
        files,
        prepared,
      );
    }
    const { rows } = await client.query<{ id: string; version: number }>(
      "SELECT id, version FROM page WHERE id = ANY ($1::uuid[])",
      [[...new Set([...ids, ...reattached, parentId].filter(Boolean))]],
    );
    const page = (await selectPage(client, id, PAGE_FIELDS)) as Page;
    // Also the parent it may have returned below.
    if (page.parentId !== null && !rows.some((r) => r.id === page.parentId)) {
      await recordPage(client, workspaceId, placeId, page.parentId);
    }
    await followMissedContent(client, ids);
    await recordPages(client, workspaceId, placeId, "upsert", rows);
    await recordMovedFiles(client, files.moving, restored.from, placeId);
    await recordCopies(client, files.copied);
    return { status: "restored" as const, page, files };
  });
}

/** The job that follows the content passes over a page in the trash, so it is due again afterwards. */
async function followMissedContent(
  client: PoolClient,
  ids: string[],
): Promise<void> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT h.page_id AS id FROM page_head h
      WHERE h.page_id = ANY ($1::uuid[]) AND (h.revision > 0 OR h.state_revision IS NULL)
        AND NOT EXISTS (SELECT 1 FROM page_content c
                         WHERE c.page_id = h.page_id AND c.revision >= h.revision)`,
    [ids],
  );
  for (const { id } of rows) {
    await followSoon(client, id);
  }
}

/**
 * Puts the pages back below their parents which waited at the top for them: those whose parent
 * just came back, and those just restored whose parent is there. Returns their ids. A page that
 * has become an ancestor of its former parent meanwhile stays at the top.
 */
async function reattach(client: PoolClient, ids: string[]): Promise<string[]> {
  const waiting = await client.query<{ id: string; parentId: string }>(
    `SELECT c.id, m.id AS "parentId"
       FROM page c JOIN page m ON m.id = c.restore_parent_id AND m.place_id = c.place_id
      WHERE c.parent_id IS NULL AND (m.id = ANY ($1::uuid[]) OR c.id = ANY ($1::uuid[]))`,
    [ids],
  );
  const done: string[] = [];
  for (const { id, parentId } of waiting.rows) {
    const result = await client.query(
      `WITH RECURSIVE above (id) AS (
         SELECT $2::uuid
         UNION
         SELECT p.parent_id FROM above a JOIN page p ON p.id = a.id WHERE p.parent_id IS NOT NULL
       )
       UPDATE page SET parent_id = $2, restore_parent_id = NULL
        WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM above WHERE above.id = $1)`,
      [id, parentId],
    );
    if (result.rowCount === 1) done.push(id);
  }
  return done;
}

/** Another page may have taken the position meanwhile: the restored one goes behind it. */
async function separate(
  client: PoolClient,
  placeId: string,
  parentId: string | null,
  pageId: string,
): Promise<void> {
  const order =
    parentId === null
      ? {
          table: "page",
          ownerColumn: "place_id",
          ownerId: placeId,
          condition: "parent_id IS NULL",
        }
      : { table: "page", ownerColumn: "parent_id", ownerId: parentId };
  const level =
    parentId === null
      ? "o.place_id = p.place_id AND o.parent_id IS NULL"
      : "o.parent_id = p.parent_id";
  const taken = await client.query<{ id: string }>(
    `SELECT o.id FROM page p JOIN page o
         ON ${level} AND o.position = p.position AND o.id <> p.id
      WHERE p.id = $1 LIMIT 1`,
    [pageId],
  );
  if (!taken.rows[0]) return;
  const position = await positionBehind(
    client,
    order,
    pageId,
    taken.rows[0].id,
  );
  await client.query("UPDATE page SET position = $2::numeric WHERE id = $1", [
    pageId,
    position,
  ]);
}

/** The place the page returns to, if everybody could read it there. */
export function publicReturnOf(
  actor: Actor,
  pageId: string,
): Promise<string | null> {
  if (!UUID.test(pageId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) =>
    withTrash(client, async () => {
      const found = await selectTrashed(client, pageId);
      if (!found) return null;
      const back = await selectPublicReturn(client, pageId, found.placeId);
      return back.opened ? found.placeId : null;
    }),
  );
}

/**
 * What restoring the page in that place would do: how many pages come back and who of its members
 * did not see them where they were. Refused like the restoration, changes nothing.
 */
export async function previewPageRestoration(
  actor: Actor,
  pageId: string,
  target: PagePlace,
): Promise<PageMovePreview> {
  if (!UUID.test(pageId)) return { status: "not_found" };
  const id = pageId.toLowerCase();
  const select = ({ read }: PreparedFiles) =>
    withActingAccount(actor, (client) =>
      withTrash(client, async () => {
        const found = await selectTrashed(client, id);
        if (!found) return { status: "not_found" as const };
        const moves = target.id.toLowerCase() !== found.placeId;
        if (moves) {
          const place = await checkTarget(client, found.workspaceId, target, [
            found.placeId,
          ]);
          if (place.status !== "ok") return place;
          if (place.archived) return { status: "archived" as const };
        }
        const ids = await selectDeletedTogether(client, id, found.deletedWith);
        const refusal = moves ? await refuseLeaving(client, ids) : null;
        if (refusal) return refusal;
        const files = moves
          ? await previewPageFiles(client, ids, found.placeId, read)
          : NO_FILES_PREVIEW;
        if (!files) return UNREAD;
        return {
          status: "ok" as const,
          pages: ids.length,
          ...(await compareReaders(client, found.placeId, target.id)),
          newHistoryReaders: await selectNewHistoryReaders(
            client,
            found.placeId,
            target.id,
          ),
          files,
          endingShares: moves
            ? await selectEndingShares(client, [id], ids)
            : NO_ENDING_SHARES,
          publicChange: await selectPublicReturn(client, id, target.id),
          unselectableFields: await selectUnselectableFields(
            client,
            ids,
            target.id,
          ),
        };
      }),
    );
  return (await withPages(
    actor,
    undefined,
    () => preparePageRestoration(actor, id, target, null),
    select,
  )) as PageMovePreview;
}

/**
 * Deletes for good what has been in the trash for as long as its workspace keeps it. For the
 * worker: it acts for no account, and to such a transaction the policies show nothing but these
 * pages.
 */
export async function purgeTrashedPages(): Promise<void> {
  const expired = await query<{ id: string; workspaceId: string }>(
    `SELECT id, workspace_id AS "workspaceId" FROM page
      WHERE deleted_at IS NOT NULL AND app.trash_until(workspace_id, deleted_at) <= now()
      ORDER BY deleted_at`,
  );
  // One transaction each: recording locks the sequence of the workspace.
  for (const { id, workspaceId } of expired.rows) {
    await withTransaction(async (client) => {
      await client.query("SELECT app.lock_page_tree($1)", [workspaceId]);
      await lockEditorGroups(client, [id]);
      await client.query("SELECT app.detach_expired_subpages($1)", [id]);
      const gone = await client.query<{ placeId: string; version: number }>(
        `DELETE FROM page WHERE id = $1 AND app.trash_until(workspace_id, deleted_at) <= now()
         RETURNING place_id AS "placeId", version`,
        [id],
      );
      if (!gone.rows[0]) return;
      const { placeId, version } = gone.rows[0];
      await recordChange(client, {
        workspaceId,
        projectId: placeId,
        objectType: "page",
        objectId: id,
        kind: "delete",
        version,
      });
    });
  }
}
