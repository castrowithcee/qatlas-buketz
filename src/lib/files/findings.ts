import { checkInstanceAdmin, type InstanceAdminCheck } from "@/lib/auth/access";
import { accountActor } from "@/lib/auth/actor";
import {
  isScanEnabled,
  scannerVersion,
  type ScannerVersion,
} from "@/lib/clamav";
import { withActingAccount } from "@/lib/db";
import { errorFields, log } from "@/lib/log";
import { hasBearerCredential } from "@/lib/tokens";

/**
 * The virus scan as the administration of the instance sees it: its state and its findings. Not
 * exported by index.ts, which the worker bundles.
 */

// A hanging connection must not hold up the page.
const STATUS_TIMEOUT_MS = 2_000;
const MAX_PAGE_SIZE = 100;

export type ScanOverview =
  | { enabled: false }
  /** scanner: null while it does not answer. */
  | { enabled: true; scanner: ScannerVersion | null };

export async function getScanOverview(): Promise<ScanOverview> {
  if (!isScanEnabled()) return { enabled: false };
  try {
    return {
      enabled: true,
      scanner: await scannerVersion(undefined, STATUS_TIMEOUT_MS),
    };
  } catch (error) {
    log("warn", "the virus scanner does not answer", errorFields(error));
    return { enabled: true, scanner: null };
  }
}

/** Without the name or content of the file. Workspace and account are null when gone. */
export type FileFinding = {
  id: string;
  foundAt: Date;
  threat: string;
  workspace: string | null;
  account: string | null;
};

/**
 * One page of the findings, newest first. before is the id of the last entry of the page before.
 * For an instance admin with a confirmed second factor in person; the database checks it again.
 */
export async function listFileFindings(
  headers: Headers,
  input: { limit: number; before: string | null },
): Promise<
  | { status: "ok"; items: FileFinding[]; next: string | null }
  | {
      status:
        | Exclude<InstanceAdminCheck, { ok: true }>["reason"]
        | "token_not_allowed";
    }
> {
  if (hasBearerCredential(headers)) return { status: "token_not_allowed" };
  const check = await checkInstanceAdmin(headers);
  if (!check.ok) return { status: check.reason };
  const limit = Math.min(Math.max(Math.trunc(input.limit), 1), MAX_PAGE_SIZE);
  return withActingAccount(
    accountActor(check.session.user.id),
    async (client) => {
      // One extra row tells whether another page follows.
      const { rows } = await client.query<FileFinding>(
        `SELECT f.id::text AS id, f.found_at AS "foundAt", f.threat,
                w.name AS workspace, u.name AS account
           FROM file_finding f
           LEFT JOIN workspace w ON w.id = f.workspace_id
           LEFT JOIN auth_user u ON u.id = f.account_id
          WHERE $1::bigint IS NULL OR f.id < $1::bigint
          ORDER BY f.id DESC
          LIMIT $2`,
        [input.before, limit + 1],
      );
      const items = rows.slice(0, limit);
      return {
        status: "ok" as const,
        items,
        next: rows.length > limit ? items.at(-1)!.id : null,
      };
    },
  );
}
