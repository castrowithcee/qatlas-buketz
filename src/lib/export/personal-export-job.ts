import { accountActor, type Actor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
import { errorFields, log } from "@/lib/log";
import { clientMayExportArea } from "@/lib/personal/export";
import { getStorage, StorageTooLargeError } from "@/lib/storage";
import { exportOwnArea } from "./own-area";
import type { PersonalExportJob } from "./personal-export";

/** The largest archive. S3 takes 10,000 parts and two are held at a time, so this also bounds the memory. */
const MAX_BYTES = 10_000 * 16 * 1024 * 1024;

type Row = { status: "pending" | "ready" | "failed"; key: string };

/**
 * Makes the archive of an export and writes it into the storage while it reads. The storage shows
 * nothing under the key before all of it is there, and every attempt has the same key, so that no
 * second archive can arise.
 */
export async function runPersonalExport(
  payload: unknown,
  lastAttempt: boolean,
  stopping: () => boolean,
): Promise<void> {
  const { actor, workspaceId, exportId } = payload as PersonalExportJob;
  // In person and without asking for a right: the export of an account that lost them has to end.
  const owner = accountActor(actor.accountId);
  const row = await find(owner, exportId);
  if (row?.status !== "pending") return;

  const isWanted = async () =>
    (await mayExport(actor, workspaceId)) &&
    (await find(owner, exportId))?.status === "pending";
  try {
    if (!(await isWanted())) return await drop(owner, exportId, row.key);
    const limit = { key: `personal-export:${exportId}`, places: 1 };
    const archive = await exportOwnArea(actor, workspaceId, {
      authenticated: async () => !stopping() && (await isWanted()),
      limit,
    });
    // Another worker took the job over from one that is alive. Not a failure of the export.
    if (archive.status === "busy") throw new TakenError();
    if (archive.status === "not_found") throw new Error("There is no area");
    let size: number;
    try {
      ({ size } = await getStorage().write(row.key, archive.chunks, MAX_BYTES));
    } finally {
      await archive.chunks.return();
    }
    // What was read since the last look at the rights must not stay either.
    if (
      !(await mayExport(actor, workspaceId)) ||
      !(await finish(owner, exportId, size))
    ) {
      throw new Error("The export is not wanted any more");
    }
  } catch (error) {
    if (error instanceof TakenError) throw error;
    const now = await find(owner, exportId);
    // By another worker, under the same key.
    if (now?.status === "ready") return;
    if (!now || !(await mayExport(actor, workspaceId))) {
      return drop(owner, exportId, row.key);
    }
    const isTooLarge = error instanceof StorageTooLargeError;
    if (isTooLarge || lastAttempt) await giveUp(owner, exportId);
    if (!isTooLarge) throw error;
    log("warn", "personal export too large", errorFields(error));
  }
}

class TakenError extends Error {
  constructor() {
    super("Another worker makes this export");
    this.name = "TakenError";
  }
}

const mayExport = (actor: Actor, workspaceId: string) =>
  withActingAccount(actor, (client) =>
    clientMayExportArea(client, workspaceId),
  );

const find = (owner: Actor, exportId: string): Promise<Row | undefined> =>
  withActingAccount(owner, async (client) => {
    const { rows } = await client.query<Row>(
      "SELECT status, storage_key AS key FROM personal_export WHERE id = $1",
      [exportId],
    );
    return rows[0];
  });

/** From now on it can be fetched for a day. False when it was discarded meanwhile. */
const finish = (owner: Actor, exportId: string, size: number) =>
  withActingAccount(owner, async (client) => {
    const { rowCount } = await client.query(
      `UPDATE personal_export
          SET status = 'ready', size = $2, finished_at = now(), expires_at = now() + interval '24 hours'
        WHERE id = $1 AND status = 'pending'`,
      [exportId, size],
    );
    return rowCount === 1;
  });

const giveUp = (owner: Actor, exportId: string) =>
  withActingAccount(owner, (client) =>
    client.query(
      "UPDATE personal_export SET status = 'failed', finished_at = now() WHERE id = $1 AND status = 'pending'",
      [exportId],
    ),
  );

/** Leaves nothing of an export that nobody may have or wants any more. */
async function drop(owner: Actor, exportId: string, key: string) {
  await withActingAccount(owner, (client) =>
    client.query("DELETE FROM personal_export WHERE id = $1", [exportId]),
  );
  await getStorage().delete(key);
  // Last: until here the entry leads the cleanup to the archive.
  await query("DELETE FROM file_removal WHERE storage_key = $1", [key]);
}
