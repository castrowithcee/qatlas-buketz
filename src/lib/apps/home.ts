import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { WORKSPACE_PERMISSIONS } from "@/lib/permissions/catalog";
import { knownSymbol } from "@/lib/symbols/library";
import type { GrantedApp } from "./use";

export type OwnApp = GrantedApp & {
  /** Where it is reached, see address-rules.ts. */
  address: string;
};

/**
 * The apps of an account that has nothing else on the whole instance: no place, no page, no right in a workspace.
 * Qatlas One has nothing to show it but these. Empty when also the last of them was taken away, null for everybody who has
 * more, and without any membership.
 */
export function listOnlyApps(actor: Actor): Promise<OwnApp[] | null> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ only: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM workspace_member m WHERE m.user_id = $1)
          AND NOT EXISTS (SELECT 1 FROM app.places_with_permission('project.view'))
          AND NOT EXISTS (SELECT 1 FROM app.shared_pages('project.view'))
          AND NOT EXISTS (SELECT 1 FROM instance_admin i WHERE i.user_id = $1)
          AND NOT EXISTS (SELECT 1 FROM workspace_member m CROSS JOIN unnest($2::text[]) p (permission)
                           WHERE m.user_id = $1 AND app.has_workspace_permission(m.workspace_id, p.permission)) AS only`,
      [actor.accountId, [...WORKSPACE_PERMISSIONS]],
    );
    if (!rows[0]!.only) return null;
    const { rows: apps } = await client.query<OwnApp>(
      `SELECT g.id, g.name, g.icon, g.color, g.can_edit AS "canEdit", f.address
         FROM workspace_member m
        CROSS JOIN LATERAL app.granted_apps(m.workspace_id) g
        CROSS JOIN LATERAL app.find_app(g.id::text) f
        WHERE m.user_id = $1
        ORDER BY lower(g.name), g.id`,
      [actor.accountId],
    );
    return apps.map((app) => ({ ...app, icon: knownSymbol(app.icon) }));
  });
}
