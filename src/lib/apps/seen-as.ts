import type { Actor } from "@/lib/auth/actor";
import { UUID } from "@/lib/bases/shared";
import { withActingAccount } from "@/lib/db";
import { knownSymbol } from "@/lib/symbols/library";
import type { OpenApp } from "./use";

/**
 * An app with the eyes of a person who has access to it, for whoever manages its base and only with a session. The
 * database decides with every call who may look and at whom, see app.app_people, and makes the transaction read only.
 * What changes something takes no person. Whose eyes can be chosen is searched, see the scope "app_eyes" of
 * src/lib/people/.
 */

/** Whether the app is in the workspace and the actor manages its base. */
export function managesAppIn(
  actor: Actor,
  workspaceId: string,
  appId: string,
): Promise<boolean> {
  if (!UUID.test(workspaceId) || !UUID.test(appId))
    return Promise.resolve(false);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query(
      "SELECT 1 FROM base_app WHERE id = $1 AND workspace_id = $2 AND deleted_at IS NULL",
      [appId, workspaceId],
    );
    return rows.length > 0;
  });
}

export type AppSeenAs = OpenApp & {
  /** Something can be missing that the person sees, because the actor does not see where it comes from. */
  isLimited: boolean;
};

/**
 * What openApp gives the person, but for what the actor may not see. Null for everybody who may not look, for a person
 * without access, and when there is no such app, always the same.
 */
export function openAppAs(
  actor: Actor,
  appId: string,
  personId: string,
): Promise<AppSeenAs | null> {
  if (!UUID.test(appId) || !UUID.test(personId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ app: AppSeenAs | null }>(
      "SELECT app.open_app_as($1, $2) AS app",
      [appId, personId],
    );
    const app = rows[0]!.app;
    return app && { ...app, icon: knownSymbol(app.icon) };
  });
}
