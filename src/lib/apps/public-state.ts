import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import type { LockRefused } from "@/lib/bases/shared";
import { withActingAccount } from "@/lib/db";
import { lockPlace } from "@/lib/places";
import {
  lockManaged,
  selectManaged,
  type ManagedApp,
  type NotManaged,
} from "./access";
import {
  selectLastContent,
  tellPublicNews,
  type AppPublicNews,
} from "./preview-parts";
import {
  EDIT_DAYS_BOUNDS,
  PUBLIC_APP_LIMIT_BOUNDS,
  type PublicAppEditLinks,
  type PublicAppLimits,
} from "./public-limits";

/**
 * Whether everybody opens an app without an account. Everything here needs project.manage in the base and a person,
 * never a token. The database ends the state when the app or its base goes into the trash, and nothing brings it back.
 * What everybody gets is in reader.ts.
 */

/** Why an app cannot become public. One that is public already rests while the workspace allows none: switched_off. */
export type PublicAppRefusal =
  "personal_area" | "archived" | "unpublished" | "switched_off";

type State = {
  isPublic: boolean;
  refused: PublicAppRefusal | null;
  /** Of a public app, with how many entries of today count against the limit. */
  limits: (PublicAppLimits & { entriesToday: number }) | null;
  /** Of a public app. */
  editLinks: PublicAppEditLinks | null;
};

async function selectState(client: PoolClient, appId: string): Promise<State> {
  const { rows } = await client.query<State>(
    `SELECT p.app_id IS NOT NULL AS "isPublic",
            CASE WHEN p.app_id IS NOT NULL THEN json_build_object(
              'dailyEntries', p.daily_entries, 'addressEntries', p.address_entries, 'entriesToday', COALESCE((
                SELECT c.entries FROM base_app_entry_count c
                 WHERE c.app_id = a.id AND c.day = (now() AT TIME ZONE app.zone_or_default(b.time_zone))::date), 0)) END AS limits,
            CASE WHEN p.app_id IS NOT NULL THEN json_build_object('isOn', p.edit_links, 'days', p.edit_days) END AS "editLinks",
            CASE WHEN NOT app.may_share_with_groups(a.base_id) THEN 'personal_area'
                 WHEN NOT s.public_apps THEN 'switched_off'
                 WHEN b.archived_at IS NOT NULL THEN 'archived'
                 WHEN NOT EXISTS (SELECT 1 FROM base_app_version v WHERE v.app_id = a.id) THEN 'unpublished'
            END AS refused
       FROM base_app a
       JOIN base b ON b.id = a.base_id
       JOIN workspace_setting s ON s.workspace_id = a.workspace_id
       LEFT JOIN base_app_public p ON p.app_id = a.id
      WHERE a.id = $1`,
    [appId],
  );
  return rows[0]!;
}

export type GetPublicAppStateResult = ({ status: "ok" } & State) | NotManaged;

export function getPublicAppState(
  actor: Actor,
  baseId: string,
  appId: string,
): Promise<GetPublicAppStateResult> {
  return withActingAccount(actor, async (client) => {
    const app = await selectManaged(client, actor, baseId, appId);
    if (app.status !== "ok") return app;
    return { status: "ok" as const, ...(await selectState(client, app.id)) };
  });
}

/** All that everybody would read of the version in use. */
export type PublicAppPreview = AppPublicNews & {
  /** Of all that was looked at. makeAppPublic takes it. */
  token: string;
};

async function buildPreview(
  client: PoolClient,
  baseId: string,
  appId: string,
): Promise<PublicAppPreview> {
  const { number, ...after } = (await selectLastContent(client, appId))!;
  const news = await tellPublicNews(client, baseId, appId, {
    after,
    before: null,
  });
  const token = createHash("sha256")
    .update(JSON.stringify([appId, number, news]))
    .digest("hex");
  return { ...news, token };
}

type Refused = { status: PublicAppRefusal | "already_public" };

/** Null when the app can become public. */
async function refusalOf(
  client: PoolClient,
  { id }: ManagedApp,
): Promise<Refused | null> {
  const { isPublic, refused } = await selectState(client, id);
  if (isPublic) return { status: "already_public" };
  return refused && { status: refused };
}

export type PreviewPublicAppResult =
  { status: "ok"; preview: PublicAppPreview } | Refused | NotManaged;

/** What everybody could read then. Changes nothing. */
export function previewPublicApp(
  actor: Actor,
  baseId: string,
  appId: string,
): Promise<PreviewPublicAppResult> {
  return withActingAccount<PreviewPublicAppResult>(actor, async (client) => {
    const app = await selectManaged(client, actor, baseId, appId);
    if (app.status !== "ok") return app;
    const refused = await refusalOf(client, app);
    if (refused) return refused;
    const preview = await buildPreview(client, baseId, app.id);
    return { status: "ok", preview };
  });
}

export type MakeAppPublicResult =
  | { status: "public" }
  /** Not public: the preview that the token was taken from no longer holds. */
  | { status: "changed"; preview: PublicAppPreview }
  | Refused
  | LockRefused;

/** Opens the app to everybody, as long as the preview of it is still the one of `token`. */
export function makeAppPublic(
  actor: Actor,
  baseId: string,
  appId: string,
  { token }: { token: string },
): Promise<MakeAppPublicResult> {
  return withActingAccount<MakeAppPublicResult>(actor, async (client) => {
    const app = await lockManaged(client, actor, baseId, appId);
    if (app.status !== "ok") return app;
    // Publishing takes this lock, so the version in use stays the one that is looked at.
    await client.query(
      "SELECT 1 FROM base_app_draft WHERE id = $1 FOR NO KEY UPDATE",
      [app.id],
    );
    const refused = await refusalOf(client, app);
    if (refused) return refused;
    const preview = await buildPreview(client, baseId, app.id);
    if (preview.token !== token) return { status: "changed", preview };
    await client.query(
      `INSERT INTO base_app_public (app_id, workspace_id, base_id, created_by)
       VALUES ($1, $2, $3, $4)`,
      [app.id, app.workspaceId, baseId, actor.accountId],
    );
    return { status: "public" };
  });
}

export type ChangePublicAppLimitsResult =
  | { status: "changed" }
  | { status: "not_public" }
  /** A number outside of PUBLIC_APP_LIMIT_BOUNDS. */
  | { status: "invalid_limit"; limit: keyof PublicAppLimits }
  | LockRefused;

/** How much everybody together, and one address, may send. Whoever makes apps public may change that. */
export function changePublicAppLimits(
  actor: Actor,
  baseId: string,
  appId: string,
  limits: PublicAppLimits,
): Promise<ChangePublicAppLimitsResult> {
  return withActingAccount<ChangePublicAppLimitsResult>(
    actor,
    async (client) => {
      const app = await lockManaged(client, actor, baseId, appId);
      if (app.status !== "ok") return app;
      for (const limit of ["dailyEntries", "addressEntries"] as const) {
        const { min, max } = PUBLIC_APP_LIMIT_BOUNDS[limit];
        const value = limits[limit];
        if (!Number.isInteger(value) || value < min || value > max) {
          return { status: "invalid_limit", limit };
        }
      }
      const { rowCount } = await client.query(
        "UPDATE base_app_public SET daily_entries = $2, address_entries = $3 WHERE app_id = $1",
        [app.id, limits.dailyEntries, limits.addressEntries],
      );
      return { status: rowCount ? "changed" : "not_public" };
    },
  );
}

export type ChangePublicAppEditLinksResult =
  | { status: "changed" }
  /** invalid_days: outside of EDIT_DAYS_BOUNDS. */
  | { status: "not_public" | "invalid_days" }
  | LockRefused;

/**
 * Whether whoever sends a form gets a link to change that again, and how long a new one lasts. Off, those that there are
 * open nothing until it is on again.
 */
export function changePublicAppEditLinks(
  actor: Actor,
  baseId: string,
  appId: string,
  { isOn, days }: PublicAppEditLinks,
): Promise<ChangePublicAppEditLinksResult> {
  return withActingAccount<ChangePublicAppEditLinksResult>(
    actor,
    async (client) => {
      const app = await lockManaged(client, actor, baseId, appId);
      if (app.status !== "ok") return app;
      const { min, max } = EDIT_DAYS_BOUNDS;
      if (!Number.isInteger(days) || days < min || days > max) {
        return { status: "invalid_days" };
      }
      const { rowCount } = await client.query(
        "UPDATE base_app_public SET edit_links = $2, edit_days = $3 WHERE app_id = $1",
        [app.id, isOn, days],
      );
      return { status: rowCount ? "changed" : "not_public" };
    },
  );
}

/** Only who was invited opens the app from then on. Also in an archived base, and for owners from their list. */
export function endPublicApp(
  actor: Actor,
  baseId: string,
  appId: string,
): Promise<{ status: "ended" } | NotManaged> {
  return withActingAccount(actor, async (client) => {
    const found = await selectManaged(client, actor, baseId, appId);
    if (found.status !== "ok") return found;
    await lockPlace(client, baseId);
    // After the lock: a right that was taken meanwhile is gone here.
    const app = await selectManaged(client, actor, baseId, appId);
    if (app.status !== "ok") return app;
    await client.query("DELETE FROM base_app_public WHERE app_id = $1", [
      app.id,
    ]);
    return { status: "ended" as const };
  });
}
