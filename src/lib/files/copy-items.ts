import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import { errorFields, log } from "@/lib/log";
import { COPY_MAX_BYTES, COPY_MAX_FILES } from "@/lib/pages/rules";
import {
  checkTarget,
  lockPlaces,
  type TargetRefusal,
} from "@/lib/places/target";
import {
  areCurrent,
  copyContents,
  CopyError,
  recordCopies,
  releaseCopies,
  selectCopyable,
  type FileCopy,
} from "./copy";
import {
  createFileFolder,
  lockFolderTree,
  selectFoldersAbove,
} from "./folders";
import { checkRequest, selectItems, type MoveFilesRequest } from "./move";
import { FOLDER_MAX_DEPTH } from "./rules";

/**
 * Copying files and folders into a place, all or nothing. A folder brings what is in it, a file its
 * current released version. The copies are new files of the actor: earlier versions, attachments and
 * whatever points to the originals stay with those. Needs project.view where they are and project.edit
 * in the target.
 */

export type CopyFilesRequest = Omit<MoveFilesRequest, "from">;
export type CopyFilesRefusal =
  | {
      status:
        /** One of them does not exist for the actor. */
        | "not_found"
        /** The target. */
        | "archived"
        /** Not in the target place. */
        | "unknown_folder"
        /** Deeper than FOLDER_MAX_DEPTH. */
        | "too_deep"
        /** More than FILE_MOVE_MAX_ITEMS named. */
        | "too_many"
        /** More than COPY_MAX_FILES files or folders, or COPY_MAX_BYTES. */
        | "too_much_to_copy"
        /** Only files that have no released version. */
        | "not_released"
        /** One of them was changed or moved since the contents were copied. */
        | "elsewhere"
        /** The storage failed. */
        | "copy_failed";
    }
  | TargetRefusal;

type Plan = {
  status: "ok";
  workspaceId: string;
  /** Each behind the one it lies in. Null: directly in the target. */
  folders: { id: string; name: string; parentId: string | null }[];
  files: { id: string; folderId: string | null }[];
  skipped: number;
};

/** What would be copied, or why it may not be. Of a folder and something in it the folder counts. */
async function selectPlan(
  client: PoolClient,
  { files: named, folders: roots, target }: CopyFilesRequest,
): Promise<Plan | CopyFilesRefusal> {
  const items = await selectItems(client, { files: named, folders: roots });
  if (items.length < named.length + roots.length) {
    return { status: "not_found" };
  }
  const { workspaceId } = items[0]!;
  if (items.some((item) => item.workspaceId !== workspaceId)) {
    return { status: "place_not_found" };
  }
  const place = await checkTarget(client, workspaceId, target, []);
  if (place.status !== "ok") return place;
  if (place.archived) return { status: "archived" };
  const above =
    target.folderId === null
      ? []
      : await selectFoldersAbove(client, target.folderId);
  if (target.folderId !== null && above[0]?.placeId !== target.id) {
    return { status: "unknown_folder" };
  }
  const { rows: folders } = await client.query<
    Plan["folders"][number] & { depth: number }
  >(
    `WITH RECURSIVE below (id, place_id, parent_id, name, depth) AS (
       SELECT id, place_id, NULL::uuid, name, 1 FROM file_folder WHERE id = ANY ($1::uuid[])
       UNION ALL
       SELECT d.id, d.place_id, d.parent_id, d.name, b.depth + 1
         FROM below b JOIN file_folder d ON d.place_id = b.place_id AND d.parent_id = b.id
     )
     SELECT id, name, max(depth) AS depth,
            (array_agg(parent_id ORDER BY depth DESC))[1] AS "parentId"
       FROM below GROUP BY id, name ORDER BY max(depth), id`,
    [roots],
  );
  if (above.length + (folders.at(-1)?.depth ?? 0) > FOLDER_MAX_DEPTH) {
    return { status: "too_deep" };
  }
  const { rows: found } = await client.query<{
    id: string;
    folderId: string | null;
  }>(
    `SELECT id, CASE WHEN folder_id = ANY ($2::uuid[]) THEN folder_id END AS "folderId"
       FROM file WHERE id = ANY ($1::uuid[]) OR folder_id = ANY ($2::uuid[])`,
    [named, folders.map(({ id }) => id)],
  );
  const folderOf = new Map(found.map(({ id, folderId }) => [id, folderId]));
  const sources = await selectCopyable(client, [...folderOf.keys()]);
  if (
    sources.length > COPY_MAX_FILES ||
    folders.length > COPY_MAX_FILES ||
    sources.reduce((sum, { size }) => sum + size, 0) > COPY_MAX_BYTES
  ) {
    return { status: "too_much_to_copy" };
  }
  if (sources.length + folders.length === 0) return { status: "not_released" };
  return {
    status: "ok",
    workspaceId,
    folders,
    files: sources.map(({ id }) => ({ id, folderId: folderOf.get(id)! })),
    skipped: found.length - sources.length,
  };
}

export type PreparedFilesCopy = {
  status: "prepared";
  request: CopyFilesRequest;
  workspaceId: string;
  copies: FileCopy[];
};

/** Copies the contents, in front of copyFiles. Whoever calls it passes the copies on to discardCopies in the end. */
export async function prepareFilesCopy(
  actor: Actor,
  input: CopyFilesRequest,
): Promise<PreparedFilesCopy | CopyFilesRefusal> {
  const request = checkRequest(input);
  if ("status" in request) return request;
  const plan = await withActingAccount(actor, (client) =>
    selectPlan(client, request),
  );
  if (plan.status !== "ok") return plan;
  try {
    const copies = await copyContents(
      actor,
      request.target.id,
      plan.files.map(({ id }) => id),
    );
    return {
      status: "prepared",
      request,
      workspaceId: plan.workspaceId,
      copies,
    };
  } catch (error) {
    if (!(error instanceof CopyError)) throw error;
    log("error", "files not copied", errorFields(error.cause));
    return { status: "copy_failed" };
  }
}

export type CopyFilesResult =
  | {
      status: "copied";
      files: number;
      folders: number;
      /** Files that have no released version, which are not copied. */
      skipped: number;
    }
  | CopyFilesRefusal;

export function copyFiles(
  actor: Actor,
  { request, workspaceId, copies }: PreparedFilesCopy,
): Promise<CopyFilesResult> {
  const { target } = request;
  return withSharedTransaction(actor, async (client) => {
    await lockFolderTree(client, workspaceId);
    await lockPlaces(client, [target.id]);
    // Holds off the archiving. The answer comes with the plan.
    await client.query("SELECT app.place_takes_files($1)", [target.id]);
    const plan = await selectPlan(client, request);
    if (plan.status !== "ok") return plan;
    const { folders, files, skipped } = plan;
    const folderOf = new Map(files.map(({ id, folderId }) => [id, folderId]));
    if (
      copies.length !== files.length ||
      copies.some(({ source }) => !folderOf.has(source)) ||
      !(await areCurrent(client, copies))
    ) {
      return { status: "elsewhere" as const };
    }
    const newFolders = new Map<string | null, string | null>([
      [null, target.folderId],
    ]);
    for (const { id, name, parentId } of folders) {
      const created = await createFileFolder(actor, target, {
        name,
        parentId: newFolders.get(parentId),
      });
      if (created.status !== "created") {
        throw new Error(`A folder was not copied: ${created.status}`);
      }
      newFolders.set(id, created.folder.id);
    }
    await releaseCopies(client, copies, target.id);
    const inFolders = copies
      .map(({ id, source }) => ({
        id,
        folderId: newFolders.get(folderOf.get(source)!),
      }))
      .filter(({ folderId }) => folderId);
    await client.query("SELECT app.return_files($1, $2)", [
      inFolders.map(({ id }) => id),
      inFolders.map(({ folderId }) => folderId),
    ]);
    await recordCopies(
      client,
      copies.map(({ id }) => id),
    );
    return {
      status: "copied" as const,
      files: files.length,
      folders: folders.length,
      skipped,
    };
  });
}
