import type { Actor } from "@/lib/auth/actor";
import { UUID } from "@/lib/bases/shared";
import { withActingAccount } from "@/lib/db";
import { findGaps, type AppGap, type PublishedApp } from "./format";
import { reachOf, selectAppVersion } from "./read";
import { loadAppSource } from "./source";

/** What an app leaves out for those who use it: where it comes from, and what in it leads nowhere. */
export type AppOrigin = {
  baseId: string;
  /** The version in use with its gaps. Null for whoever does not manage the base. */
  published: (PublishedApp & { gaps: AppGap[] }) | null;
};

/** Null for whoever does not see the base, and just the same when there is no such app or none that is published. */
export function getAppOrigin(
  actor: Actor,
  appId: string,
): Promise<AppOrigin | null> {
  if (!UUID.test(appId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ baseId: string }>(
      'SELECT a.base_id AS "baseId" FROM published_base_app a WHERE a.id = $1',
      [appId],
    );
    const baseId = rows[0]?.baseId;
    const reach = baseId && (await reachOf(client, baseId));
    if (!baseId || !reach) return null;
    if (reach !== "manages") return { baseId, published: null };
    const { rows: versions } = await client.query<{ number: number }>(
      "SELECT v.number FROM base_app_version v WHERE v.app_id = $1 ORDER BY v.number DESC LIMIT 1",
      [appId],
    );
    const version =
      versions[0] &&
      (await selectAppVersion(client, baseId, appId, versions[0].number));
    if (!version) return { baseId, published: null };
    const { document: app, views } = version;
    const source = await loadAppSource(client, baseId, appId, [app], {
      copies: views,
    });
    return { baseId, published: { app, views, gaps: findGaps(app, source) } };
  });
}
