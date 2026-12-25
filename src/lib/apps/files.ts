import type { Actor } from "@/lib/auth/actor";
import { UUID } from "@/lib/bases/shared";
import { withActingAccount } from "@/lib/db";
import type { SharedDownload } from "@/lib/shares/files";
import { getStorage } from "@/lib/storage";
import { isAppPlace, type AppPlace } from "./entries";

/**
 * The content of a file that an entry has in a field which the app shows. Null for all else, whether there is such a
 * file or not. Asked for with the place in the app and the entry, which the database judges anew, see
 * app.app_entry_file.
 */
export async function getAppFile(
  actor: Actor,
  place: AppPlace,
  entryId: string,
  fileId: string,
): Promise<SharedDownload | null> {
  if (!isAppPlace(place) || !UUID.test(entryId) || !UUID.test(fileId)) {
    return null;
  }
  const { appId, pageId, blockId } = place;
  const file = await withActingAccount(actor, async (client) => {
    const { rows } = await client.query<
      Omit<SharedDownload, "open"> & { storageKey: string }
    >(
      `SELECT name, content_type AS "contentType", size::double precision AS size, sha256, storage_key AS "storageKey"
         FROM app.app_entry_file($1, $2, $3, $4, $5)`,
      [appId, pageId, blockId, entryId, fileId],
    );
    return rows[0];
  });
  if (!file) return null;
  const { storageKey, ...told } = file;
  return { ...told, open: (range) => getStorage().read(storageKey, range) };
}
