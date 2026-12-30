import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { AdministrationDenied } from "@/lib/permissions";
import { deniedFor, whole } from "./trash";

/**
 * Whether calendar subscriptions show what the tasks of the workspace are about, see src/lib/calendars/. The rights
 * are those of its trash, see trash.ts.
 */

export type CalendarTitles = {
  shown: boolean;
  /** Of all settings of the workspace. */
  version: number;
};

type Client = Parameters<Parameters<typeof withActingAccount>[1]>[0];

async function readSetting(
  client: Client,
  workspaceId: string,
): Promise<CalendarTitles> {
  const { rows } = await client.query<CalendarTitles>(
    "SELECT calendar_titles AS shown, version FROM workspace_setting WHERE workspace_id = $1",
    [workspaceId],
  );
  return rows[0]!;
}

export function getCalendarTitles(
  actor: Actor,
  workspaceId: string,
): Promise<
  ({ status: "ok" } & CalendarTitles) | { status: AdministrationDenied }
> {
  return withActingAccount(actor, async (client) => {
    const denied = await deniedFor(client, actor, workspaceId);
    if (denied) return { status: denied };
    return {
      status: "ok" as const,
      ...(await readSetting(client, workspaceId)),
    };
  });
}

export type ChangeCalendarTitlesResult =
  | { status: "changed"; setting: CalendarTitles }
  | { status: "version_conflict"; currentVersion: number }
  | { status: AdministrationDenied };

export function changeCalendarTitles(
  actor: Actor,
  workspaceId: string,
  input: { shown: boolean; version: number },
): Promise<ChangeCalendarTitlesResult> {
  return withActingAccount(actor, async (client) => {
    const denied = await deniedFor(client, actor, workspaceId);
    if (denied) return { status: denied };
    const { rows } = await client.query<{
      result:
        | { status: "changed" }
        | { status: "version_conflict"; currentVersion: number };
    }>("SELECT app.change_calendar_titles($1, $2, $3) AS result", [
      workspaceId,
      input.shown,
      whole(input.version),
    ]);
    const { result } = rows[0]!;
    if (result.status !== "changed") return result;
    return {
      status: result.status,
      setting: await readSetting(client, workspaceId),
    };
  });
}
