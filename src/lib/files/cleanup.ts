import { query } from "@/lib/db";
import { log } from "@/lib/log";
import { getStorage, isStorageKey } from "@/lib/storage";

// As app.file_upload_until: longer than any upload can still be writing.
const STALE_WRITE_MS = 24 * 60 * 60 * 1000;
const BATCH = 100;

/**
 * Ends uploads that were never released, files of the chat that were never sent and exports whose
 * time is over, and deletes every content nothing refers to any more. The rows go first: from then
 * on the upload cannot be released, and triggers put its content on the list app.file_removal, where
 * it stays until the storage has deleted it.
 */
export async function cleanUpFiles(): Promise<void> {
  await query(
    "DELETE FROM file_upload WHERE app.file_upload_until(created_at) <= now()",
  );
  let more: boolean | undefined = true;
  while (more) {
    // One channel at a time, as whoever writes there waits for it.
    const step = await query<{ more: boolean }>(
      "SELECT app.purge_spare_chat_files() AS more",
    );
    more = step.rows[0]?.more;
  }
  await query("DELETE FROM personal_export WHERE expires_at <= now()");
  const storage = getStorage();
  let failure: unknown;
  let after = "";
  for (;;) {
    const due = await query<{ key: string }>(
      `SELECT storage_key AS key FROM file_removal
        WHERE due_at <= now() AND storage_key > $1
        ORDER BY storage_key LIMIT $2`,
      [after, BATCH],
    );
    for (const { key } of due.rows) {
      after = key;
      try {
        // No driver ever stored anything under such a key, and none will take it later.
        if (isStorageKey(key)) await storage.delete(key);
        // Written by hand, the key may be the name of a file.
        else log("error", "invalid storage key dropped from the removals");
        await query("DELETE FROM file_removal WHERE storage_key = $1", [key]);
      } catch (error) {
        // One content that cannot be deleted must not hold up the others.
        failure ??= error;
      }
    }
    if (due.rows.length < BATCH) break;
  }
  await storage.removeStale(STALE_WRITE_MS);
  if (failure) throw failure;
}
