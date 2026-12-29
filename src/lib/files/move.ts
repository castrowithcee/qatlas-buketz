import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { PlaceKind } from "@/lib/permissions";
import {
  checkTarget,
  compareReaders,
  holdBases,
  inArchivedBaseSql,
  lockPlaces,
  type PlaceReader,
  type TargetRefusal,
} from "@/lib/places/target";
import { recordChanges } from "@/lib/sync";
import { shortIdSql } from "@/lib/tasks/short-id";
import { lockFolderTree, selectFoldersAbove } from "./folders";
import type { FilePlace } from "./index";
import { recordMovedFiles } from "./moved";
import {
  FILE_MOVE_MAX_ITEMS,
  FILE_MOVE_MAX_TOTAL,
  FOLDER_MAX_DEPTH,
} from "./rules";

/**
 * Moving files and folders, inside their place or to another one of the workspace, all or nothing.
 * A folder takes along what is in it, a file all its versions (app.move_files). Whatever points to a
 * file keeps doing so. An attachment goes along when its task is in the target project too, else the
 * move is refused. Nothing gets a new version of its content.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MoveFilesRequest = {
  files: string[];
  folders: string[];
  target: FilePlace & {
    /** Null for the top of the place. */
    folderId: string | null;
  };
  /**
   * Only while all of them still lie directly there, such as for taking a move back: moving them on
   * was somebody's decision.
   */
  from?: { placeId: string; folderId: string | null };
};

export type MoveFilesRefusal =
  | {
      status:
        /** One of them does not exist for the actor. */
        | "not_found"
        /** The actor may not edit where one of them lies. */
        | "forbidden"
        /** The target, or a base in which one of them lies. */
        | "archived"
        /** Not in the target place. */
        | "unknown_folder"
        /** The target folder is one of them or lies in one. */
        | "cycle"
        /** Deeper than FOLDER_MAX_DEPTH. */
        | "too_deep"
        /** More than FILE_MOVE_MAX_ITEMS named, or FILE_MOVE_MAX_TOTAL for another place. */
        | "too_many"
        /** One of them does not lie where the request says, or has moved just now. */
        | "elsewhere";
    }
  | TargetRefusal
  | AttachedRefusal;
/** Tasks outside the target have one of the files attached. */
export type AttachedRefusal = {
  status: "attached";
  /**
   * The first of them that the actor sees. In the trash means it would come back without its
   * attachment.
   */
  tasks: { id: string; title: string; isInTrash: boolean }[];
  total: number;
};
const TASKS_NAMED = 20;

type Item = {
  kind: "file" | "folder";
  id: string;
  workspaceId: string;
  placeId: string;
  placeKind: PlaceKind;
  folderId: string | null;
  isEditable: boolean;
  isInArchivedBase: boolean;
};

/** Those of the named files and folders that the actor sees. */
export async function selectItems(
  client: PoolClient,
  { files, folders }: Pick<MoveFilesRequest, "files" | "folders">,
): Promise<Item[]> {
  const { rows } = await client.query<Item>(
    `SELECT x.kind, x.id, x.workspace_id AS "workspaceId", x.place_id AS "placeId",
            p.kind AS "placeKind", x.folder_id AS "folderId",
            x.place_id IN (SELECT app.places_with_permission('project.edit')) AS "isEditable",
            ${inArchivedBaseSql("x.place_id")} AS "isInArchivedBase"
       FROM (SELECT 'file' AS kind, id, workspace_id, place_id, folder_id
               FROM file WHERE id = ANY ($1::uuid[])
             UNION ALL
             SELECT 'folder', id, workspace_id, place_id, parent_id
               FROM file_folder WHERE id = ANY ($2::uuid[])) x
       JOIN place p ON p.id = x.place_id
      ORDER BY x.kind, x.id`,
    [files, folders],
  );
  return rows;
}

type Plan = {
  status: "ok";
  workspaceId: string;
  items: Item[];
  /** Whether something goes to another place. */
  leaves: boolean;
  /** What changes its place or folder, as far as the actor sees it. */
  files: string[];
  folders: { id: string; placeId: string }[];
};

/** What the move would take along, or why it may not happen. Writes and locks nothing. */
async function selectPlan(
  client: PoolClient,
  request: MoveFilesRequest,
): Promise<Plan | MoveFilesRefusal> {
  const { target, from } = request;
  const items = await selectItems(client, request);
  if (items.length < request.files.length + request.folders.length) {
    return { status: "not_found" };
  }
  if (items.some(({ isEditable }) => !isEditable)) {
    return { status: "forbidden" };
  }
  if (items.some(({ isInArchivedBase }) => isInArchivedBase)) {
    return { status: "archived" };
  }
  const { workspaceId } = items[0]!;
  if (items.some((item) => item.workspaceId !== workspaceId)) {
    return { status: "place_not_found" };
  }
  const place = await checkTarget(
    client,
    workspaceId,
    target,
    items.map(({ placeId }) => placeId),
  );
  if (place.status !== "ok") return place;
  if (
    from &&
    items.some(
      ({ placeId, folderId }) =>
        placeId !== from.placeId || folderId !== from.folderId,
    )
  ) {
    return { status: "elsewhere" };
  }
  const leaves = items.some(({ placeId }) => placeId !== target.id);
  if (leaves && place.archived) return { status: "archived" };
  const above =
    target.folderId === null
      ? []
      : await selectFoldersAbove(client, target.folderId);
  if (target.folderId !== null && above[0]?.placeId !== target.id) {
    return { status: "unknown_folder" };
  }
  if (above.some(({ id }) => request.folders.includes(id))) {
    return { status: "cycle" };
  }
  const { rows: below } = await client.query<{
    id: string;
    placeId: string;
    depth: number;
  }>(
    `WITH RECURSIVE below (id, place_id, depth) AS (
       SELECT id, place_id, 1 FROM file_folder WHERE id = ANY ($1::uuid[])
       UNION ALL
       SELECT d.id, d.place_id, b.depth + 1
         FROM below b JOIN file_folder d ON d.place_id = b.place_id AND d.parent_id = b.id
     )
     SELECT id, place_id AS "placeId", max(depth) AS depth FROM below GROUP BY id, place_id`,
    [request.folders],
  );
  const height = Math.max(0, ...below.map(({ depth }) => depth));
  if (above.length + height > FOLDER_MAX_DEPTH) return { status: "too_deep" };
  // Of what is in the target place already only the named ones move, and only to another folder.
  const moving = new Set(
    items
      .filter((item) => item.folderId !== target.folderId)
      .map(({ id }) => id),
  );
  const folders = below.filter(
    ({ id, placeId }) => placeId !== target.id || moving.has(id),
  );
  if (!leaves) {
    const files = request.files.filter((id) => moving.has(id));
    return { status: "ok", workspaceId, items, leaves, files, folders };
  }
  const { rows: files } = await client.query<{ id: string }>(
    `SELECT id FROM file WHERE id = ANY ($1::uuid[]) AND (place_id <> $4 OR id = ANY ($5::uuid[]))
     UNION
     SELECT f.id FROM file_folder d JOIN file f ON f.place_id = d.place_id AND f.folder_id = d.id
      WHERE d.id = ANY ($2::uuid[]) AND d.place_id <> $4
     LIMIT $3`,
    [
      request.files,
      folders.map(({ id }) => id),
      FILE_MOVE_MAX_TOTAL + 1,
      target.id,
      [...moving],
    ],
  );
  if (files.length + folders.length > FILE_MOVE_MAX_TOTAL) {
    return { status: "too_many" };
  }
  const attached = await findKeepingTasks(client, request, target.id);
  if (attached) return attached;
  return {
    status: "ok",
    workspaceId,
    items,
    leaves,
    files: files.map(({ id }) => id),
    folders,
  };
}

/** Why the files have to stay for tasks that are not in the target, null when nothing holds them. */
export async function findKeepingTasks(
  client: PoolClient,
  { files, folders }: Pick<MoveFilesRequest, "files" | "folders">,
  targetId: string,
): Promise<AttachedRefusal | null> {
  type Keeping = AttachedRefusal["tasks"][number];
  const { rows } = await client.query<Keeping | { id: null }>(
    `SELECT id, title, trashed AS "isInTrash" FROM app.tasks_keeping_files($1, $2, $3)
      ORDER BY lower(title), id`,
    [files, folders, targetId],
  );
  return rows.length === 0
    ? null
    : {
        status: "attached",
        tasks: rows.filter((row) => row.id !== null).slice(0, TASKS_NAMED),
        total: rows.length,
      };
}

/** Each once and in the form of the database. Null when one of them is no id. */
function normalize(request: MoveFilesRequest): MoveFilesRequest | null {
  const { target, from } = request;
  const each = (ids: string[]) => [
    ...new Set(ids.map((id) => id.toLowerCase())),
  ];
  const [files, folders] = [each(request.files), each(request.folders)];
  if (![...files, ...folders].every((id) => UUID.test(id))) return null;
  return {
    files,
    folders,
    target: {
      kind: target.kind,
      id: target.id.toLowerCase(),
      folderId: target.folderId?.toLowerCase() ?? null,
    },
    ...(from && {
      from: {
        placeId: from.placeId.toLowerCase(),
        folderId: from.folderId?.toLowerCase() ?? null,
      },
    }),
  };
}

/** What needs no database: the refusal, or the request to go on with. */
export function checkRequest(
  input: MoveFilesRequest,
): MoveFilesRequest | { status: "not_found" | "too_many" | "unknown_folder" } {
  const request = normalize(input);
  if (!request || request.files.length + request.folders.length === 0) {
    return { status: "not_found" };
  }
  if (request.files.length + request.folders.length > FILE_MOVE_MAX_ITEMS) {
    return { status: "too_many" };
  }
  const { folderId } = request.target;
  if (folderId !== null && !UUID.test(folderId)) {
    return { status: "unknown_folder" };
  }
  return request;
}

export type MovedFileItem = Pick<Item, "kind" | "id"> & {
  /** Where it was, for the way back. */
  from: FilePlace & { folderId: string | null };
};
export type MoveFilesResult =
  | {
      status: "moved";
      items: MovedFileItem[];
      /** How many changed their place or folder, as far as the actor sees them. */
      files: number;
      folders: number;
    }
  | MoveFilesRefusal;

/** The files and folders that change, by the place they leave. */
const byPlace = <T extends { placeId: string }>(all: T[]) =>
  Map.groupBy(all, ({ placeId }) => placeId);

/**
 * Puts the files and folders into the folder or to the top of the place. Needs project.edit where
 * they are and there, project.manage where something goes into or out of a personal area, and an
 * archived place takes nothing new. Inside their place it only orders. An archived base keeps what
 * it has.
 */
export function moveFiles(
  actor: Actor,
  input: MoveFilesRequest,
): Promise<MoveFilesResult> {
  const request = checkRequest(input);
  if ("status" in request) return Promise.resolve(request);
  const { target } = request;
  return withActingAccount(actor, async (client) => {
    // First without a lock, so that whoever may not move them holds nobody up.
    const before = await selectPlan(client, request);
    if (before.status !== "ok") return before;
    await lockFolderTree(client, before.workspaceId);
    const placeIds = new Set(before.items.map(({ placeId }) => placeId));
    placeIds.add(target.id);
    await lockPlaces(client, [...placeIds]);
    // Holds off the archiving. The answer comes with the plan.
    await client.query("SELECT app.place_takes_files($1)", [target.id]);
    await holdBases(client, [...placeIds]);
    await client.query("SELECT app.hold_moving_files($1, $2)", [
      request.files,
      // Inside of its place a folder changes nothing for what is in it.
      before.leaves ? request.folders : [],
    ]);
    const plan = await selectPlan(client, request);
    if (plan.status !== "ok") return plan;
    if (
      plan.leaves !== before.leaves ||
      plan.items.some(({ placeId }) => !placeIds.has(placeId))
    ) {
      return { status: "elsewhere" as const };
    }
    const { rows: changed } = await client.query<{
      id: string;
      placeId: string;
      now: string;
    }>(
      `SELECT id, from_place AS "placeId", now_place AS now
         FROM app.move_files($1, $2, $3, $4)`,
      [request.files, request.folders, target.id, target.folderId],
    );
    await recordFolders(client, plan, target.id);
    for (const [from, files] of byPlace(changed)) {
      for (const [to, those] of Map.groupBy(files, ({ now }) => now)) {
        const ids = those.map(({ id }) => id);
        await recordMovedFiles(client, ids, from, to);
      }
    }
    return {
      status: "moved" as const,
      items: plan.items.map(({ kind, id, placeId, placeKind, folderId }) => ({
        kind,
        id,
        from: { kind: placeKind, id: placeId, folderId },
      })),
      files: plan.files.length,
      folders: plan.folders.length,
    };
  });
}

/** Deleted at the old place and new at the other. Call it last, before that of the files. */
async function recordFolders(
  client: PoolClient,
  { workspaceId, folders }: Plan,
  targetId: string,
): Promise<void> {
  const { rows } = await client.query<{ id: string; version: number }>(
    "SELECT id, version FROM file_folder WHERE id = ANY ($1::uuid[]) ORDER BY id",
    [folders.map(({ id }) => id)],
  );
  const change = { workspaceId, objectType: "file_folder" };
  for (const [placeId, those] of byPlace(folders)) {
    if (placeId === targetId) continue;
    const left = new Set(those.map(({ id }) => id));
    await recordChanges(
      client,
      { ...change, projectId: placeId, kind: "delete" },
      rows.filter(({ id }) => left.has(id)),
    );
  }
  await recordChanges(
    client,
    { ...change, projectId: targetId, kind: "upsert" },
    rows,
  );
}

export type FileMovePreview =
  | {
      status: "ok";
      /** How many change their place or folder, as far as the actor sees them. */
      files: number;
      folders: number;
      /** Who sees the target but not every place they are in now. */
      newReaders: PlaceReader[];
      /** Whether somebody who sees one of them now would not see it there. */
      losesAccess: boolean;
      /** They keep using the files, whoever may see those. */
      usages: UsageSummary;
    }
  | MoveFilesRefusal;
/** Boards, pages and tasks that use one of several files. */
export type UsageSummary = {
  /** The first of them. */
  items: {
    kind: "board" | "entry" | "page" | "task";
    id: string;
    title: string;
  }[];
  total: number;
  /** How many more there are that the actor does not see. */
  hidden: number;
};
const USAGES_NAMED = 20;

/** What the move would do. Refused like it, changes nothing. */
export async function previewFileMove(
  actor: Actor,
  input: MoveFilesRequest,
): Promise<FileMovePreview> {
  const request = checkRequest(input);
  if ("status" in request) return request;
  const { target } = request;
  return withActingAccount(actor, async (client) => {
    const plan = await selectPlan(client, request);
    if (plan.status !== "ok") return plan;
    return {
      status: "ok" as const,
      files: plan.files.length,
      folders: plan.folders.length,
      ...(await compareItemReaders(client, plan.items, target.id)),
      usages: await selectUsages(client, plan.files),
    };
  });
}

/** Who sees the target, but not every place that the items leave for it, and the other way round. */
export async function compareItemReaders(
  client: PoolClient,
  items: { placeId: string }[],
  targetId: string,
): Promise<{ newReaders: PlaceReader[]; losesAccess: boolean }> {
  const readers = new Map<string, PlaceReader>();
  let losesAccess = false;
  for (const placeId of byPlace(items).keys()) {
    if (placeId === targetId) continue;
    const change = await compareReaders(client, placeId, targetId);
    for (const reader of change.newReaders) readers.set(reader.id, reader);
    losesAccess ||= change.losingReaders.length > 0;
  }
  return { newReaders: [...readers.values()], losesAccess };
}

export async function selectUsages(
  client: PoolClient,
  fileIds: string[],
): Promise<UsageSummary> {
  const { rows } = await client.query<{
    kind: "board" | "entry" | "page" | "task";
    id: string;
    title: string;
    shortId: string | null;
    total: number;
  }>(
    `SELECT x.*, CASE WHEN x.kind = 'task' THEN ${shortIdSql("x.id")} END AS "shortId", count(*) OVER ()::integer AS total FROM (
       SELECT 'board' AS kind, b.id, b.name AS title FROM board b
        WHERE b.deleted_at IS NULL
          AND b.id IN (SELECT board_id FROM board_file_usage WHERE file_id = ANY ($1::uuid[]))
       UNION ALL
       SELECT 'entry', e.id,
              COALESCE((SELECT app.base_entry_name(n.id, n.type, e.doc, n.conversion_id, e.converted) #>> '{}' FROM base_field n
                         WHERE n.table_id = e.table_id ORDER BY n.position, n.id LIMIT 1), '') FROM base_entry e
        WHERE e.id IN (SELECT entry_id FROM base_entry_file WHERE file_id = ANY ($1::uuid[]))
       UNION ALL
       SELECT 'page', p.id, p.title FROM page p
        WHERE p.deleted_at IS NULL
          AND p.id IN (SELECT page_id FROM page_file_usage WHERE file_id = ANY ($1::uuid[]))
       UNION ALL
       SELECT 'task', t.id, t.title FROM task t
        WHERE t.deleted_at IS NULL
          AND t.id IN (SELECT task_id FROM task_attachment WHERE file_id = ANY ($1::uuid[]))
     ) x ORDER BY x.kind, lower(x.title), x.id LIMIT $2`,
    [fileIds, USAGES_NAMED],
  );
  const hidden = await client.query<{ count: number }>(
    "SELECT app.count_hidden_usages($1) AS count",
    [fileIds],
  );
  return {
    items: rows.map(({ kind, id, title, shortId }) => ({
      kind,
      id,
      title,
      shortId,
    })),
    total: rows[0]?.total ?? 0,
    hidden: hidden.rows[0]!.count,
  };
}
