import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { FILE_WITH_VERSION, type ScanStatus } from "./shown";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FileState = { id: string; state: ScanStatus };

/**
 * The scan state of those files that the acting account sees and that are not known to be clean.
 * A file that is hidden from it, such as one of somebody else still being scanned, is left out.
 */
export async function selectFileStates(
  client: PoolClient,
  ids: string[],
): Promise<FileState[]> {
  const wanted = ids.filter((id) => UUID.test(id));
  if (wanted.length === 0) return [];
  const { rows } = await client.query<FileState>(
    `SELECT f.id, v.scan_state AS state FROM ${FILE_WITH_VERSION}
      WHERE f.id = ANY ($1::uuid[]) AND v.scan_state <> 'clean'`,
    [wanted],
  );
  return rows;
}

export function readFileStates(
  actor: Actor,
  ids: string[],
): Promise<FileState[]> {
  return withActingAccount(actor, (client) => selectFileStates(client, ids));
}
