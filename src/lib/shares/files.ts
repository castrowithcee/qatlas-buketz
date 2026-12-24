import type { Readable } from "node:stream";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { getStorage, type ByteRange } from "@/lib/storage";
import { withSharedPages } from "./access";
import { clientHasSharedPage, isShared } from "./page";
import { UUID } from "./shared";

/**
 * The files that a shared page shows, for whoever has a share of it: those in the place of the page
 * that everybody there sees, in the version that the virus scan has released. Always asked for with
 * the page, and without anything that is not about the content itself.
 */

/** The files `f` with their version `v` that the page $1 shows. Inside withSharedPages. */
export const SHARED_FILES = `page p
  JOIN file f ON f.place_id = p.place_id AND f.only_for IS NULL AND f.deleted_at IS NULL
   AND f.id IN (SELECT u.file_id FROM page_file_usage u WHERE u.page_id = $1)
  JOIN file_version v ON v.file_id = f.id AND v.number = f.version AND v.scan_state IN ('clean', 'unscanned')
 WHERE p.id = $1 AND ${isShared("p.id")}`;

export type SharedFile = {
  id: string;
  name: string;
  /** Determined from the content. */
  contentType: string;
  /** In bytes. */
  size: number;
  /** unscanned: not known to be clean. */
  scanStatus: "clean" | "unscanned";
};
/** Sort key of the last entry of a part. */
export type SharedFileCursor = { name: string; id: string };
export type SharedFiles = {
  items: SharedFile[];
  next: SharedFileCursor | null;
};

const COLUMNS = `f.id, v.name, v.content_type AS "contentType", v.size::double precision AS size,
  v.scan_state AS "scanStatus"`;
const NAME_KEY = "lower(left(v.name, 60))";

/** By name. Null when the page is not shared with the actor. */
export function listSharedFiles(
  actor: Actor,
  pageId: string,
  input: { limit: number; after: SharedFileCursor | null },
): Promise<SharedFiles | null> {
  if (!UUID.test(pageId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) =>
    withSharedPages(client, async () => {
      if (!(await clientHasSharedPage(client, pageId))) return null;
      const { rows } = await client.query<SharedFile & { key: string }>(
        `SELECT ${COLUMNS}, ${NAME_KEY} AS key FROM ${SHARED_FILES}
            AND ($2::text IS NULL OR (${NAME_KEY}, f.id) > ($2::text, $3::uuid))
          ORDER BY ${NAME_KEY}, f.id LIMIT $4`,
        [
          pageId,
          input.after?.name ?? null,
          input.after?.id ?? null,
          input.limit + 1,
        ],
      );
      const part = rows.slice(0, input.limit);
      const last = part.at(-1);
      return {
        items: part.map(({ id, name, contentType, size, scanStatus }) => ({
          id,
          name,
          contentType,
          size,
          scanStatus,
        })),
        next:
          last && rows.length > input.limit
            ? { name: last.key, id: last.id }
            : null,
      };
    }),
  );
}

export type SharedDownload = {
  name: string;
  contentType: string;
  size: number;
  /** Tells one content from another. Not the number of the version, which tells of earlier ones. */
  sha256: string;
  /** Opens the content, which whoever calls it must read to the end or destroy. */
  open(range?: ByteRange): Promise<Readable>;
};

/** Null also for a file that the page does not show, whether or not it exists. */
export async function getSharedDownload(
  actor: Actor,
  pageId: string,
  fileId: string,
): Promise<SharedDownload | null> {
  if (!UUID.test(pageId) || !UUID.test(fileId)) return null;
  const file = await withActingAccount(actor, (client) =>
    withSharedPages(client, async () => {
      const { rows } = await client.query<
        Omit<SharedDownload, "open"> & { storageKey: string }
      >(
        `SELECT ${COLUMNS}, v.sha256, v.storage_key AS "storageKey" FROM ${SHARED_FILES} AND f.id = $2`,
        [pageId, fileId],
      );
      return rows[0];
    }),
  );
  if (!file) return null;
  const { name, contentType, size, sha256, storageKey } = file;
  return {
    name,
    contentType,
    size,
    sha256,
    open: (range) => getStorage().read(storageKey, range),
  };
}
