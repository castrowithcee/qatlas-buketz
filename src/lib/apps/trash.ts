import type { Actor } from "@/lib/auth/actor";
import { lockBase, UUID, type LockRefused } from "@/lib/bases/shared";
import {
  selectTrashed,
  withTrash,
  type TrashedBaseObject,
} from "@/lib/bases/trash";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { selectApp, type BaseApp } from "./read";
import { recordApp, selectShown, toResult } from "./write";

/**
 * Apps in the trash of their base, see src/lib/bases/trash.ts, which also lists them there. Draft and versions stay
 * with the app and come back with it. The database shows deleted ones only to those who manage the base.
 */

export type DeleteBaseAppResult =
  { status: "deleted"; app: TrashedBaseObject } | LockRefused | VersionConflict;

/** Whoever uses the app loses it at once. */
export function deleteBaseApp(
  actor: Actor,
  baseId: string,
  appId: string,
  /** Of the app, not of its draft. */
  version: number,
): Promise<DeleteBaseAppResult> {
  return withActingAccount<DeleteBaseAppResult>(actor, async (client) => {
    const base = await lockBase(client, baseId);
    if (base.status !== "ok") return base;
    const before = await selectApp(client, baseId, appId);
    if (!before) return { status: "not_found" };
    const { id } = before;
    const conflict = await lockVersion(client, "base_app", id, version);
    if (conflict) return conflict;
    const shown = await selectShown(client, baseId, id);
    await withTrash(client, () =>
      client.query(
        "UPDATE base_app SET deleted_at = clock_timestamp() WHERE id = $1",
        [id],
      ),
    );
    const [app] = await selectTrashed(client, baseId, "app", [id]);
    const { workspaceId } = base;
    await recordApp(client, { workspaceId, baseId }, id, shown, null, "delete");
    return { status: "deleted", app: app! };
  });
}

export type RestoreBaseAppResult =
  | { status: "restored"; app: BaseApp }
  /** Also for an app that is not in the trash, or no longer. */
  | LockRefused
  | VersionConflict;

/** Takes an app out of the trash, published if it was. Another one may stand in its place: then it goes behind that. */
export function restoreBaseApp(
  actor: Actor,
  baseId: string,
  appId: string,
  version: number,
): Promise<RestoreBaseAppResult> {
  return withActingAccount<RestoreBaseAppResult>(actor, async (client) => {
    const base = await lockBase(client, baseId);
    if (base.status !== "ok") return base;
    const [found] = UUID.test(appId)
      ? await selectTrashed(client, baseId, "app", [appId])
      : [];
    if (!found) return { status: "not_found" };
    if (found.version !== version) {
      return { status: "version_conflict", currentVersion: found.version };
    }
    await withTrash(client, () =>
      client.query(
        `UPDATE base_app a
            SET deleted_at = NULL,
                position = CASE WHEN EXISTS (
                    SELECT 1 FROM base_app x
                     WHERE x.base_id = a.base_id AND x.deleted_at IS NULL AND x.position = a.position)
                  THEN COALESCE((SELECT (min(x.position) + a.position) * 0.5 FROM base_app x
                                  WHERE x.base_id = a.base_id AND x.deleted_at IS NULL AND x.position > a.position),
                                a.position + 1)
                  ELSE a.position END
          WHERE a.id = $1 AND a.deleted_at IS NOT NULL`,
        [found.id],
      ),
    );
    const app = await selectApp(client, baseId, found.id);
    // The worker was faster.
    if (!app) return { status: "not_found" };
    const { workspaceId } = base;
    const { draftVersion } = app.management;
    await recordApp(
      client,
      { workspaceId, baseId },
      app.id,
      null,
      draftVersion,
    );
    return { status: "restored", app: toResult(app) };
  });
}
