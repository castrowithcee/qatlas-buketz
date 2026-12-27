import type { PoolClient } from "pg";
import { checkInstanceAdmin, type InstanceAdminCheck } from "@/lib/auth/access";
import { accountActor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { hasBearerCredential } from "@/lib/tokens";

/**
 * How much a workspace may store. For an instance admin in person with a confirmed second factor, which the database
 * checks once more. Nothing here tells how much is stored: whoever may see that reads the usage. That a workspace takes
 * no more is a StorageLimitError, whichever way something comes in.
 */

export type StorageLimit = {
  workspaceId: string;
  /** Null without a limit. */
  maxBytes: number | null;
  /** Goes along with a change. 0 before the first one. */
  version: number;
};

type Denied =
  Exclude<InstanceAdminCheck, { ok: true }>["reason"] | "token_not_allowed";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function asInstanceAdmin<T>(
  headers: Headers,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T | { status: Denied }> {
  if (hasBearerCredential(headers)) return { status: "token_not_allowed" };
  const check = await checkInstanceAdmin(headers);
  if (!check.ok) return { status: check.reason };
  return withActingAccount(accountActor(check.session.user.id), fn);
}

/** Of every workspace of the instance. */
export const listStorageLimits = (
  headers: Headers,
): Promise<{ status: "ok"; limits: StorageLimit[] } | { status: Denied }> =>
  asInstanceAdmin(headers, async (client) => {
    const { rows } = await client.query<StorageLimit>(
      `SELECT workspace_id AS "workspaceId", max_bytes::float8 AS "maxBytes", version
         FROM app.read_storage_limits()`,
    );
    return { status: "ok" as const, limits: rows };
  });

export type SetStorageLimitResult =
  /** Also when it was the same before. */
  | { status: "changed"; version: number }
  /** Changed by somebody else since version was read. */
  | { status: "conflict" }
  /** Also for a deleted workspace. */
  | { status: "not_found" }
  /** Neither null nor a whole number of bytes above 0. */
  | { status: "invalid" }
  | { status: Denied };

/**
 * Null ends the limit. One below what is stored is fine: nothing goes, and nothing more comes in. What is just being
 * uploaded may still get beyond it.
 */
export async function setStorageLimit(
  headers: Headers,
  workspaceId: string,
  { maxBytes, version }: Pick<StorageLimit, "maxBytes" | "version">,
): Promise<SetStorageLimitResult> {
  return asInstanceAdmin<SetStorageLimitResult>(headers, async (client) => {
    if (!UUID.test(workspaceId)) return { status: "not_found" };
    if (
      maxBytes !== null &&
      !(Number.isSafeInteger(maxBytes) && maxBytes > 0)
    ) {
      return { status: "invalid" };
    }
    // No version of a stored limit.
    if (!Number.isInteger(version) || Math.abs(version) > 2 ** 31 - 1) {
      return { status: "conflict" };
    }
    const { rows } = await client.query<{ result: SetStorageLimitResult }>(
      "SELECT app.set_storage_limit($1, $2, $3) AS result",
      [workspaceId, maxBytes, version],
    );
    return rows[0]!.result;
  });
}
