import type { PoolClient } from "pg";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { INSTANCE_SETTINGS } from "@/lib/instance-settings/catalog";
import {
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
} from "@/lib/permissions";
import { trashDaysSchema, type TrashDays } from "./trash-days";

/**
 * How long the trash of a workspace keeps tasks, pages and files. Needs workspace_settings.manage and a
 * confirmed TOTP, never a token. What counts is the shorter one of the days of the workspace and
 * the limit of the instance (instance setting "trash.max_days"), see app.trash_until.
 */

export async function deniedFor(
  client: Pick<PoolClient, "query">,
  actor: Actor,
  workspaceId: string,
): Promise<AdministrationDenied | null> {
  const denied = await clientWorkspaceAdministrationDenied(
    client,
    actor,
    workspaceId,
    "workspace_settings.manage",
  );
  return denied ?? (actor.tokenId === undefined ? null : "forbidden");
}

export type WorkspaceTrash = {
  workspaceName: string;
  /** What the workspace chose. Can be above maxDays when the limit was lowered later. */
  days: TrashDays;
  effectiveDays: TrashDays;
  maxDays: TrashDays;
  version: number;
};

/** Anything else, from a form for example, counts as none. */
export const whole = (value: unknown) =>
  z.int32().safeParse(value).data ?? null;
export const orUnlimited = (days: number | null): TrashDays =>
  days ?? "unlimited";

export function getWorkspaceTrash(
  actor: Actor,
  workspaceId: string,
): Promise<
  ({ status: "ok" } & WorkspaceTrash) | { status: AdministrationDenied }
> {
  return withActingAccount(actor, async (client) => {
    const denied = await deniedFor(client, actor, workspaceId);
    if (denied) return { status: denied };
    const { rows } = await client.query<{
      workspaceName: string;
      days: number | null;
      effectiveDays: number | null;
      maxDays: unknown;
      version: number;
    }>(
      `SELECT w.name AS "workspaceName", s.trash_days AS days, s.version, i.value AS "maxDays",
              app.effective_trash_days(s.trash_days, i.value) AS "effectiveDays"
         FROM workspace_setting s JOIN workspace w ON w.id = s.workspace_id
              LEFT JOIN instance_setting i ON i.key = 'trash.max_days'
        WHERE s.workspace_id = $1`,
      [workspaceId],
    );
    const { workspaceName, days, effectiveDays, maxDays, version } = rows[0]!;
    const limit = trashDaysSchema.safeParse(maxDays);
    return {
      status: "ok" as const,
      workspaceName,
      days: orUnlimited(days),
      effectiveDays: orUnlimited(effectiveDays),
      maxDays: limit.success
        ? limit.data
        : INSTANCE_SETTINGS["trash.max_days"].fallback,
      version,
    };
  });
}

export type ChangeWorkspaceTrashResult =
  | { status: "changed" }
  | { status: "invalid" }
  | { status: "above_limit"; maxDays: TrashDays }
  /** Nothing changed. entries is what would be deleted for good, to be passed on as confirmed. */
  | { status: "confirmation_required"; entries: number }
  | { status: "version_conflict"; currentVersion: number }
  | { status: AdministrationDenied };

/**
 * Every shorter time needs confirmed: the number of entries the person was told they lose. When
 * another number would go by now, it asks again.
 */
export async function changeWorkspaceTrash(
  actor: Actor,
  workspaceId: string,
  input: { days: unknown; version: number; confirmed: number | null },
): Promise<ChangeWorkspaceTrashResult> {
  const days = trashDaysSchema.safeParse(input.days);
  if (!days.success) return { status: "invalid" };
  return withActingAccount(actor, async (client) => {
    const denied = await deniedFor(client, actor, workspaceId);
    if (denied) return { status: denied };
    const { rows } = await client.query<{
      result: Exclude<
        ChangeWorkspaceTrashResult,
        { status: AdministrationDenied | "invalid" }
      >;
    }>("SELECT app.change_trash_days($1, $2, $3, $4) AS result", [
      workspaceId,
      days.data === "unlimited" ? null : days.data,
      whole(input.version),
      whole(input.confirmed),
    ]);
    return rows[0]!.result;
  });
}
