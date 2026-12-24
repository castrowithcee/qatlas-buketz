import type { PoolClient } from "pg";
import { runAtEnd } from "@/lib/db";

/**
 * Records files that have changed their place or folder, and their attachments: deleted at the old
 * place and new at the other, so its members learn nothing about where they went. Call it last.
 */
export async function recordMovedFiles(
  client: PoolClient,
  fileIds: string[],
  from: string,
  to: string,
): Promise<void> {
  if (fileIds.length === 0) return;
  await runAtEnd(client, async () => {
    await client.query("SELECT app.record_moved_files($1, $2, $3)", [
      fileIds,
      from,
      to,
    ]);
  });
}

/** Records files that went into the trash or came out of it, and their attachments. Call it last. */
export async function recordTrashedFiles(
  client: PoolClient,
  fileIds: string[],
  kind: "upsert" | "delete",
): Promise<void> {
  await runAtEnd(client, async () => {
    await client.query("SELECT app.record_trashed_files($1, $2)", [
      fileIds,
      kind,
    ]);
  });
}
