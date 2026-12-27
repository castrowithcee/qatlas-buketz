import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
} from "@/lib/permissions";
import { whole } from "@/lib/workspaces/trash";
import { read } from ".";

/**
 * How long a workspace keeps its audit log. Read by whoever reads the log, changed only by an owner in person with a
 * confirmed TOTP. The change is a line of the log, see app.audit_retention.
 */

export const AUDIT_RETENTION_MAX_MONTHS = 1200;
const monthsSchema = z.int().min(1).max(AUDIT_RETENTION_MAX_MONTHS);

export type AuditRetention = {
  months: number;
  /** Of all settings of the workspace. */
  version: number;
};

export function getAuditRetention(
  actor: Actor,
  workspaceId: string,
): Promise<
  ({ status: "ok" } & AuditRetention) | { status: AdministrationDenied }
> {
  return read(actor, workspaceId, async (client) => {
    const { rows } = await client.query<AuditRetention>(
      "SELECT audit_months AS months, version FROM workspace_setting WHERE workspace_id = $1",
      [workspaceId],
    );
    return { status: "ok" as const, ...rows[0]! };
  });
}

export type ChangeAuditRetentionResult =
  | ({ status: "changed" } & AuditRetention)
  | { status: "invalid" }
  /** Nothing changed. lines is how many would be deleted for good, to be passed on as confirmed. */
  | { status: "confirmation_required"; lines: number }
  | { status: "version_conflict"; currentVersion: number }
  | { status: AdministrationDenied };

/**
 * Every shorter time needs confirmed: the number of lines the person was told they lose. When another number would go
 * by now, it asks again.
 */
export async function changeAuditRetention(
  actor: Actor,
  workspaceId: string,
  input: { months: unknown; version: number; confirmed: number | null },
): Promise<ChangeAuditRetentionResult> {
  const months = monthsSchema.safeParse(input.months);
  if (!months.success) return { status: "invalid" };
  return withActingAccount(actor, async (client) => {
    const denied =
      (await clientWorkspaceAdministrationDenied(
        client,
        actor,
        workspaceId,
        "places.manage",
      )) ?? (actor.tokenId === undefined ? null : "forbidden");
    if (denied) return { status: denied };
    const { rows } = await client.query<{
      result: Exclude<
        ChangeAuditRetentionResult,
        { status: AdministrationDenied | "invalid" }
      >;
    }>("SELECT app.change_audit_months($1, $2, $3, $4) AS result", [
      workspaceId,
      months.data,
      whole(input.version),
      whole(input.confirmed),
    ]);
    return rows[0]!.result;
  });
}
