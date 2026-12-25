import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import type { AdministrationDenied } from "@/lib/permissions";
import { knownSymbol } from "@/lib/symbols/library";
import { ownerDenied } from "./shared";

/**
 * The public apps of a workspace for its owners. Making one public and ending that is in src/lib/apps/public-state.ts,
 * where owners end them too: they manage every base of the team.
 */

export type ListedPublicApp = {
  id: string;
  name: string;
  /** A name of the library of symbols. */
  icon: string | null;
  /** #rrggbb. */
  color: string | null;
  /** For appAddressPath. */
  address: string;
  base: { id: string; name: string };
  /** Calendar date in UTC. */
  createdOn: string;
};
export type PublicAppSettings = {
  /** Whether the workspace allows public apps. While it does not, all of them rest. */
  allowed: boolean;
  /** Of the settings of the workspace, for a change. */
  version: number;
  /** By base and name. */
  apps: ListedPublicApp[];
};

/** Every app in the workspace that is public, for its owners. */
export function getPublicAppSettings(
  actor: Actor,
  workspaceId: string,
): Promise<
  ({ status: "ok" } & PublicAppSettings) | { status: AdministrationDenied }
> {
  return withActingAccount(actor, async (client) => {
    const denied = await ownerDenied(client, actor, workspaceId);
    if (denied) return { status: denied };
    const setting = await client.query<{ allowed: boolean; version: number }>(
      "SELECT public_apps AS allowed, version FROM workspace_setting WHERE workspace_id = $1",
      [workspaceId],
    );
    const { rows } = await client.query<ListedPublicApp>(
      `SELECT a.id, a.name, a.icon, a.color, COALESCE(a.address, a.id::text) AS address,
              json_build_object('id', b.id, 'name', b.name) AS base,
              to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "createdOn"
         FROM base_app_public p
         JOIN base_app a ON a.id = p.app_id
         JOIN base b ON b.id = p.base_id
        WHERE p.workspace_id = $1
        ORDER BY lower(b.name), b.id, lower(a.name), a.id`,
      [workspaceId],
    );
    return {
      status: "ok" as const,
      ...setting.rows[0]!,
      apps: rows.map((app) => ({ ...app, icon: knownSymbol(app.icon) })),
    };
  });
}

export type AllowPublicAppsResult =
  | { status: "changed" }
  /** Nothing changed. apps is how many would be open to everybody again, to be passed on as confirmed. */
  | { status: "confirmation_required"; apps: number }
  | VersionConflict
  | { status: AdministrationDenied };

/** Whether the workspace allows public apps. Off, every one of them rests at once. */
export function allowPublicApps(
  actor: Actor,
  workspaceId: string,
  input: { allowed: boolean; version: number; confirmed: number | null },
): Promise<AllowPublicAppsResult> {
  return withActingAccount(actor, async (client) => {
    const denied = await ownerDenied(client, actor, workspaceId);
    if (denied) return { status: denied };
    const { rows } = await client.query<{
      result: Exclude<AllowPublicAppsResult, { status: AdministrationDenied }>;
    }>("SELECT app.change_public_apps($1, $2, $3, $4) AS result", [
      workspaceId,
      input.allowed,
      input.version,
      input.confirmed,
    ]);
    return rows[0]!.result;
  });
}
