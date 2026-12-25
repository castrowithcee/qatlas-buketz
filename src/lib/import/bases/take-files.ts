import type { PoolClient } from "pg";
import {
  createFileFolder,
  registerKeys,
  releaseUpload,
  type UploadTarget,
} from "@/lib/files";
import { lockPlaces } from "@/lib/places/target";
import type { StoredContent } from "../archive";
import type { ImportJob } from "../job";
import type { BaseComparison } from "./comparison";
import { importedName, selectKnownFiles, type KnownFile } from "./files";
import type { SourceFolder } from "./format";
import { BaseImportFailure, type ImportBase } from "./job";
import type { BasePlan } from "./mapping";
import { mayManage, recordOrigins, whileExecuting } from "./structure";

/**
 * The step of the execution that makes files and folders of the base out of what an archive brings along. It
 * comes before the entries, which name the files. A content leaves the import in the transaction that makes a
 * file of it or finds out that nobody needs it, so what is still there is what is still to do.
 *
 * Files are locked after entries and before the sequence of the changes, so nothing here shares a transaction
 * with the entries.
 */

/** Per transaction. */
const FOLDERS = 50;
const FILES = 25;

/** Of the folders by their id in the source, those of an earlier import, of all or of these. */
async function selectKnownFolders(
  client: PoolClient,
  { baseId, source }: ImportBase,
  ids?: readonly string[],
): Promise<Map<string, string>> {
  const { rows } = await client.query<{ originId: string; id: string }>(
    `SELECT origin_id AS "originId", folder_id AS id FROM base_import_origin
      WHERE base_id = $1 AND source = $2 AND kind = 'folder'
        AND ($3::text[] IS NULL OR origin_id = ANY ($3::text[]))`,
    [baseId, source, ids ?? null],
  );
  return new Map(rows.map(({ originId, id }) => [originId, id]));
}

/** Every folder behind the one that it lies in. One whose way up leads nowhere or in a circle lies at the top. */
export function outermostFirst(
  folders: readonly SourceFolder[],
): SourceFolder[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const sorted = new Map<string, SourceFolder>();
  for (const { id } of folders) {
    const way: SourceFolder[] = [];
    const seen = new Set<string>();
    for (
      let at = byId.get(id);
      at && !sorted.has(at.id) && !seen.has(at.id);
      at = byId.get(at.parentId ?? "")
    ) {
      seen.add(at.id);
      way.push(at);
    }
    for (const folder of way.reverse()) {
      const { parentId } = folder;
      const isPlaced = parentId !== null && sorted.has(parentId);
      sorted.set(folder.id, isPlaced ? folder : { ...folder, parentId: null });
    }
  }
  return [...sorted.values()];
}

/**
 * Adds the folders that are not there yet. By their id in the source where their files go: one that would lie
 * too deep gives them to the folder above. Null when the import no longer waits for this job.
 */
async function takeFolders(
  job: ImportJob,
  folders: readonly SourceFolder[],
): Promise<Map<string, string | null> | null> {
  if (folders.length === 0) return new Map();
  const known = await whileExecuting(job, (client, base) =>
    selectKnownFolders(client, base),
  );
  if (!known) return null;
  const places = new Map<string, string | null>(known);
  const open = outermostFirst(folders).filter(({ id }) => !known.has(id));
  for (let at = 0; at < open.length; at += FOLDERS) {
    const isCurrent = await whileExecuting(job, async (client, base) => {
      const made: Parameters<typeof recordOrigins>[2][number][] = [];
      const part = open.slice(at, at + FOLDERS);
      // Another import from this source may have been faster.
      const now = await selectKnownFolders(
        client,
        base,
        part.map(({ id }) => id),
      );
      for (const { id, name, parentId } of part) {
        if (now.has(id)) {
          places.set(id, now.get(id)!);
          continue;
        }
        const above = parentId === null ? null : (places.get(parentId) ?? null);
        const result = await createFileFolder(
          job.actor,
          { kind: "base", id: base.baseId },
          { name: importedName(name), parentId: above },
        );
        if (result.status === "archived") {
          throw new BaseImportFailure("base_archived");
        }
        // Somebody may have deleted the one above, or moved it.
        if (
          result.status === "too_deep" ||
          result.status === "unknown_parent"
        ) {
          places.set(id, result.status === "too_deep" ? above : null);
          continue;
        }
        if (result.status !== "created") {
          throw new Error("A folder could not be created");
        }
        places.set(id, result.folder.id);
        made.push({
          ...{ kind: "folder", table: null, field: null },
          ...{ source: id, target: result.folder.id },
        });
      }
      await recordOrigins(client, base, made);
      return true;
    });
    if (!isCurrent) return null;
  }
  return places;
}

/**
 * The files with a content in the import that a new or an overwritten entry names, and whether one of the
 * latter does. Only the entries that the execution writes count.
 */
async function selectNamedFiles(
  client: PoolClient,
  importId: string,
  plan: BasePlan,
): Promise<Map<string, boolean>> {
  const fields = [...plan.tables.values()].flatMap((table) =>
    [...table.fields.values()].flatMap(({ source, entry, type }) =>
      type === "file" && entry.action !== "skip"
        ? { table: table.source.id, field: source.id }
        : [],
    ),
  );
  const { rows } = await client.query<{ id: string; isOverwriting: boolean }>(
    `SELECT n.id, bool_or(x.overwrite) AS "isOverwriting"
       FROM base_import_item x
      CROSS JOIN LATERAL (
        SELECT jsonb_array_elements_text(x.data -> 'attachments' -> 'files') AS id
        UNION ALL
        SELECT e.id
          FROM jsonb_to_recordset($2::jsonb) AS f ("table" text, field text)
         CROSS JOIN LATERAL (SELECT x.data -> 'values' -> f.field AS value) v
         CROSS JOIN LATERAL jsonb_array_elements_text(
           CASE jsonb_typeof(v.value) WHEN 'array' THEN v.value WHEN 'string' THEN jsonb_build_array(v.value)
                                      ELSE '[]' END) e (id)
         WHERE f."table" = x.origin_table) n
      WHERE x.import_id = $1 AND (x.outcome = 'new' OR x.overwrite)
        AND n.id IN (SELECT c.origin_id FROM base_import_content c WHERE c.import_id = $1 AND c.origin_id IS NOT NULL)
      GROUP BY n.id`,
    [importId, JSON.stringify(fields)],
  );
  return new Map(rows.map(({ id, isOverwriting }) => [id, isOverwriting]));
}

type Waiting = StoredContent & {
  id: string;
  contentType: string;
  /** Of the file when the preview was made, null without one. */
  version: number | null;
  overwrite: boolean;
};

/** Makes files of the contents. False when the import no longer waits for this job. */
export async function takeFiles(
  job: ImportJob,
  { plan, structure }: Pick<BaseComparison, "plan" | "structure">,
): Promise<boolean> {
  const { folders, files } = structure;
  if (!folders) return true;
  const places = await takeFolders(job, folders);
  if (!places) return false;
  const byId = new Map(files.map((file) => [file.id, file]));

  /** Where the content goes, null when nobody needs it. */
  const targetOf = (
    { baseId }: ImportBase,
    { id, version, sha256, overwrite }: Waiting,
    known: KnownFile | undefined,
    named: ReadonlyMap<string, boolean>,
  ): UploadTarget | null => {
    const file = byId.get(id)!;
    const name = importedName(file.name);
    if (!known) {
      const isOwn = file.folderId !== undefined;
      if (!isOwn && !named.has(id)) return null;
      const folderId = places.get(file.folderId ?? "") ?? undefined;
      return { baseId, name, folderId };
    }
    const { fileId } = known;
    return fileId &&
      version !== null &&
      known.sha256 !== sha256 &&
      (overwrite || named.get(id))
      ? { fileId, version, name }
      : null;
  };

  // The same in every transaction, because it goes by the preview and by what was chosen then.
  let named: Map<string, boolean> | undefined;
  for (;;) {
    const taken = await whileExecuting(job, async (client, base) => {
      const { rows } = await client.query<Waiting>(
        `SELECT storage_key AS "storageKey", size::float8 AS size, sha256, origin_id AS id,
                content_type AS "contentType", file_version AS version, overwrite
           FROM base_import_content
          WHERE import_id = $1 AND origin_id IS NOT NULL ORDER BY origin_id LIMIT $2`,
        [job.importId, FILES],
      );
      if (rows.length === 0) return 0;
      const toCome = (named ??= await selectNamedFiles(
        client,
        job.importId,
        plan,
      ));
      const known = await selectKnownFiles(
        client,
        base,
        rows.map(({ id }) => id),
      );
      const isManager = await mayManage(client, base);
      const targets = rows.flatMap((content) => {
        const target = targetOf(base, content, known.get(content.id), toCome);
        return target && (isManager || !("fileId" in target))
          ? { content, target }
          : [];
      });
      await holdTargets(
        client,
        base,
        targets.map(({ target }) => target),
      );
      for (const { content, target } of targets) {
        await release(client, job, base, content, target);
      }
      // A trigger lets those go that no file has taken.
      await client.query(
        "DELETE FROM base_import_content WHERE storage_key = ANY ($1::text[])",
        [rows.map(({ storageKey }) => storageKey)],
      );
      return rows.length;
    });
    if (taken === null) return false;
    if (taken === 0) return true;
  }
}

/** Takes all locks before the first change is told, in the order of everybody who writes files. */
async function holdTargets(
  client: PoolClient,
  { baseId }: ImportBase,
  targets: readonly UploadTarget[],
): Promise<void> {
  if (targets.length === 0) return;
  await lockPlaces(client, [baseId]);
  await client.query(
    "SELECT 1 FROM file_folder WHERE id = ANY ($1::uuid[]) ORDER BY id FOR KEY SHARE",
    [
      targets.flatMap((target) =>
        "folderId" in target ? (target.folderId ?? []) : [],
      ),
    ],
  );
  await client.query(
    "SELECT 1 FROM file WHERE id = ANY ($1::uuid[]) ORDER BY id FOR UPDATE",
    [targets.flatMap((target) => ("fileId" in target ? target.fileId : []))],
  );
}

/** The last step of an upload, without a copy of the content: scan, limits and rights are the same. */
async function release(
  client: PoolClient,
  { actor }: ImportJob,
  base: ImportBase,
  { id, storageKey, size, sha256, contentType }: Waiting,
  target: UploadTarget,
): Promise<void> {
  const { workspaceId, baseId } = base;
  await registerKeys(
    client,
    actor,
    {
      workspaceId,
      projectId: null,
      teamspaceId: null,
      personalId: null,
      baseId,
    },
    [storageKey],
  );
  const released = await releaseUpload(
    actor,
    { storageKey, target },
    { size, sha256, contentType },
  );
  if (released.status === "released") {
    if ("fileId" in target) return;
    await recordOrigins(client, base, [
      {
        ...{ kind: "file", table: null, field: null },
        ...{ source: id, target: released.file.id },
      },
    ]);
    return;
  }
  if (!("fileId" in target)) {
    if (released.status === "archived") {
      throw new BaseImportFailure("base_archived");
    }
    throw new Error("A file could not be created");
  }
  // Somebody changed it since the preview, or it lies where the actor may not edit: it stays as it is.
  await client.query("DELETE FROM file_upload WHERE storage_key = $1", [
    storageKey,
  ]);
}
