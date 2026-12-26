import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { AdministrationDenied } from "@/lib/permissions";
import { deniedFor, orUnlimited, whole } from "./trash";
import { trashDaysSchema, type TrashDays } from "./trash-days";

/**
 * How long a workspace keeps the history of the entries of its bases. The rights are those of its trash, see trash.ts.
 * The instance sets no limit.
 */

export type WorkspaceHistory = {
  workspaceName: string;
  days: TrashDays;
  /** Of all settings of the workspace. */
  version: number;
};

export function getWorkspaceHistory(
  actor: Actor,
  workspaceId: string,
): Promise<
  ({ status: "ok" } & WorkspaceHistory) | { status: AdministrationDenied }
> {
  return withActingAccount(actor, async (client) => {
    const denied = await deniedFor(client, actor, workspaceId);
    if (denied) return { status: denied };
    const { rows } = await client.query<{
      workspaceName: string;
      days: number | null;
      version: number;
    }>(
      `SELECT w.name AS "workspaceName", s.history_days AS days, s.version
         FROM workspace_setting s JOIN workspace w ON w.id = s.workspace_id WHERE s.workspace_id = $1`,
      [workspaceId],
    );
    const { days, ...rest } = rows[0]!;
    return { status: "ok" as const, ...rest, days: orUnlimited(days) };
  });
}

export type ChangeWorkspaceHistoryResult =
  | { status: "changed" }
  | { status: "invalid" }
  /** Nothing changed. entries is how many changes would be deleted for good, to be passed on as confirmed. */
  | { status: "confirmation_required"; entries: number }
  | { status: "version_conflict"; currentVersion: number }
  | { status: AdministrationDenied };

/**
 * Every shorter time needs confirmed: the number of changes the person was told they lose. When another number
 * would go by now, it asks again.
 */
export async function changeWorkspaceHistory(
  actor: Actor,
  workspaceId: string,
  input: { days: unknown; version: number; confirmed: number | null },
): Promise<ChangeWorkspaceHistoryResult> {
  const days = trashDaysSchema.safeParse(input.days);
  if (!days.success) return { status: "invalid" };
  return withActingAccount(actor, async (client) => {
    const denied = await deniedFor(client, actor, workspaceId);
    if (denied) return { status: denied };
    const { rows } = await client.query<{
      result: Exclude<
        ChangeWorkspaceHistoryResult,
        { status: AdministrationDenied | "invalid" }
      >;
    }>("SELECT app.change_history_days($1, $2, $3, $4) AS result", [
      workspaceId,
      days.data === "unlimited" ? null : days.data,
      whole(input.version),
      whole(input.confirmed),
    ]);
    return rows[0]!.result;
  });
}
