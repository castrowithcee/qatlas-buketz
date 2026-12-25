import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { UUID } from "@/lib/bases/entry";
import { withActingAccount } from "@/lib/db";
import { nameInArchive } from "@/lib/export/names";
import { normalizeFileName } from "@/lib/files/rules";
import { FILE_WITH_VERSION } from "@/lib/files/shown";
import type { BaseStructure, SourceFile } from "./format";
import type { ImportBase } from "./job";
import { bringsFiles } from "./mapping";
import {
  BASE_FILE_STATES,
  type BaseFileGap,
  type BaseFileState,
} from "./rules";

/**
 * Where the files of a source stand: what an earlier import made of them and what the archive brings along.
 * They are found by the id of the source alone, never by one of this instance.
 */

/** What an earlier import made of a file, as the actor sees it now. */
export type KnownFile = {
  /** Null when the actor does not see it: scanned, blocked, deleted or elsewhere. */
  fileId: string | null;
  version: number | null;
  sha256: string | null;
  size: number | null;
  storageKey: string | null;
};

/** By their id in the source, of all files or of these. */
export async function selectKnownFiles(
  client: PoolClient,
  { baseId, source }: Pick<ImportBase, "baseId" | "source">,
  ids?: readonly string[],
): Promise<Map<string, KnownFile>> {
  const { rows } = await client.query<KnownFile & { originId: string }>(
    `SELECT o.origin_id AS "originId", x.id AS "fileId", x.number AS version, x.sha256,
            x.size::float8 AS size, x.storage_key AS "storageKey"
       FROM base_import_origin o
       -- OFFSET 0 looks up each file by its id, also with outdated statistics.
       LEFT JOIN LATERAL (
         SELECT f.id, v.number, v.sha256, v.size, v.storage_key FROM ${FILE_WITH_VERSION}
          WHERE f.id = o.file_id OFFSET 0) x ON true
      WHERE o.base_id = $1 AND o.source = $2 AND o.kind = 'file' AND o.origin_table = '' AND o.origin_field = ''
        AND ($3::text[] IS NULL OR o.origin_id = ANY ($3::text[]))`,
    [baseId, source, ids ?? null],
  );
  return new Map(rows.map(({ originId, ...file }) => [originId, file]));
}

export type ResolvedFile = {
  state: BaseFileState;
  name: string;
  /** In the base, null when there is none that the actor sees. */
  fileId: string | null;
};

export function resolveFile(
  file: SourceFile,
  /** Whether the source brings contents at all. */
  withFiles: boolean,
  known: KnownFile | undefined,
): ResolvedFile {
  const gap: BaseFileGap | null =
    file.gap ?? (withFiles ? null : "missing_file");
  const at = (state: BaseFileState) => ({
    state,
    name: file.name,
    fileId: known?.fileId ?? null,
  });
  if (!known) return at(gap ?? "new");
  if (!known.fileId) return at("unavailable_file");
  // Without a checksum the source does not say that it is another one.
  if (!file.sha256 || file.sha256 === known.sha256) return at("same");
  return at(gap ?? "different");
}

/** Those of the files with these ids that the source has. Asks nothing without any. */
export async function resolveFiles(
  client: PoolClient,
  base: Pick<ImportBase, "baseId" | "source">,
  structure: Pick<BaseStructure, "folders">,
  files: readonly SourceFile[],
): Promise<Map<string, ResolvedFile>> {
  if (files.length === 0) return new Map();
  const known = await selectKnownFiles(
    client,
    base,
    files.map(({ id }) => id),
  );
  return new Map(
    files.map((file) => [
      file.id,
      resolveFile(file, bringsFiles(structure), known.get(file.id)),
    ]),
  );
}

/** What a file or folder is called here. The source may allow more. */
export const importedName = (name: string) =>
  normalizeFileName(name) ?? nameInArchive(name);

/**
 * Those that belong to the base of the source itself, or that an entry names. Whatever else a file may list
 * has no place in the base.
 */
export const filesToCome = (
  { files }: Pick<BaseStructure, "files">,
  named: ReadonlySet<string>,
) =>
  files.filter(({ id, folderId }) => folderId !== undefined || named.has(id));

export type FileCounts = Record<BaseFileState, number>;

/** Where those of an archive stand that come with it, each once. */
export async function countFiles(
  client: PoolClient,
  base: Pick<ImportBase, "baseId" | "source">,
  structure: BaseStructure,
  named: ReadonlySet<string>,
): Promise<{ counts: FileCounts; resolved: Map<string, ResolvedFile> }> {
  const counts = Object.fromEntries(
    BASE_FILE_STATES.map((state) => [state, 0]),
  ) as FileCounts;
  const resolved = await resolveFiles(
    client,
    base,
    structure,
    filesToCome(structure, named),
  );
  for (const { state } of resolved.values()) counts[state] += 1;
  return { counts, resolved };
}

export type BaseImportFile = {
  /** From 1, in the order of the source. */
  number: number;
  /** In the source. */
  id: string;
  name: string;
  size: number | null;
  state: BaseFileState;
  fileId: string | null;
};
export type BaseImportFilePage =
  | {
      status: "ok";
      items: BaseImportFile[];
      /** Number of the last file of the page, null on the last page. */
      next: number | null;
      /** Of the import. */
      version: number;
    }
  | { status: "not_found" | "not_read" };

/** The files of the source and where they stand now, before the execution as well as after it. */
export async function listBaseImportFiles(
  actor: Actor,
  importId: string,
  {
    limit,
    after,
    state,
  }: { limit: number; after: number | null; state?: BaseFileState },
): Promise<BaseImportFilePage> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount<BaseImportFilePage>(actor, async (client) => {
    const { rows } = await client.query<{
      baseId: string;
      source: string;
      version: number;
      structure: BaseStructure | null;
    }>(
      `SELECT base_id AS "baseId", source, version, structure FROM base_import WHERE id = $1`,
      [importId],
    );
    const own = rows[0];
    if (!own) return { status: "not_found" };
    const { structure } = own;
    if (!structure) return { status: "not_read" };
    const files = structure.files.map((file, i) => ({ file, number: i + 1 }));
    const rest = files.slice(after ?? 0);
    // Only a filter needs to know all of them.
    const asked = state === undefined ? rest.slice(0, limit + 1) : rest;
    const resolved = await resolveFiles(
      client,
      own,
      structure,
      asked.map(({ file }) => file),
    );
    const found = asked.flatMap(({ file, number }): BaseImportFile | [] => {
      const { state: at, fileId } = resolved.get(file.id)!;
      if (state !== undefined && at !== state) return [];
      const { id, name, size = null } = file;
      return { number, id, name, size, state: at, fileId };
    });
    const items = found.slice(0, limit);
    return {
      status: "ok",
      items,
      next: found.length > limit ? items.at(-1)!.number : null,
      version: own.version,
    };
  });
}
