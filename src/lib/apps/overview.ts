import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { ShareHolder } from "@/lib/shares";
import { instant } from "@/lib/tasks/sql";
import { selectFirstHolders } from "./access";
import { listBaseApps, type BaseApp, type BaseAppCursor } from "./read";

/** The apps of a base with what its list says of each. */

export type ListedBaseApp = Pick<
  BaseApp,
  "id" | "name" | "icon" | "color" | "address"
> & {
  /** Of the pages that the actor gets to see in it, of an app that is not published those of the draft. */
  pageCount: number;
  /** For whoever manages the base the time of the last publication, for others when they last noticed one. */
  publishedAt: string | null;
  /** Null for whoever does not manage the base. */
  management: {
    /** Whether publishing would change something. False while nothing is published. */
    isDraftNewer: boolean;
    /** The first who have access, and how many there are. */
    holders: ShareHolder[];
    holderCount: number;
    /** Whether everybody opens it without an account. It rests while the workspace allows none. */
    publicly: "open" | "resting" | null;
  } | null;
};
export type ListedBaseAppPage = {
  items: ListedBaseApp[];
  next: BaseAppCursor | null;
};

const HOLDERS_SHOWN = 3;

/** What listBaseApps gives the actor and nothing beyond it, null when the base does not exist for the actor. */
export async function listBaseAppsWithUse(
  actor: Actor,
  baseId: string,
  input: { limit: number; after: BaseAppCursor | null },
): Promise<ListedBaseAppPage | null> {
  const page = await listBaseApps(actor, baseId, input);
  if (!page) return null;
  const ids = page.items.map(({ id }) => id);
  const manages = page.items.some(({ management }) => management);
  const items = await withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      id: string;
      pageCount: number;
      publishedAt?: string | null;
      isDraftNewer?: boolean;
      publicly?: "open" | "resting" | null;
    }>(
      manages
        ? `SELECT a.id, ${instant("v.created_at")} AS "publishedAt",
                  COALESCE(jsonb_array_length(app.open_app(a.id) -> 'pages'),
                           jsonb_array_length(d.document -> 'pages')) AS "pageCount",
                  COALESCE(v.document <> d.document, false) AS "isDraftNewer",
                  CASE WHEN p.app_id IS NOT NULL THEN
                    CASE WHEN s.public_apps THEN 'open' ELSE 'resting' END END AS publicly
             FROM base_app a JOIN base_app_draft d ON d.id = a.id
             JOIN workspace_setting s ON s.workspace_id = a.workspace_id
             LEFT JOIN base_app_public p ON p.app_id = a.id
             LEFT JOIN LATERAL (SELECT x.document, x.created_at FROM base_app_version x
                                 WHERE x.app_id = a.id ORDER BY x.number DESC LIMIT 1) v ON true
            WHERE a.id = ANY ($1::uuid[])`
        : `SELECT a.id, jsonb_array_length(app.open_app(a.id) -> 'pages') AS "pageCount"
             FROM unnest($1::uuid[]) a (id)`,
      [ids],
    );
    const holders = manages
      ? await selectFirstHolders(client, ids, HOLDERS_SHOWN)
      : [];
    return page.items.flatMap((app): ListedBaseApp[] => {
      const found = rows.find(({ id }) => id === app.id);
      // Gone since the list was read.
      if (typeof found?.pageCount !== "number") return [];
      const access = holders.find(({ appId }) => appId === app.id);
      return [
        {
          id: app.id,
          name: app.name,
          icon: app.icon,
          color: app.color,
          address: app.address,
          pageCount: found.pageCount,
          publishedAt: manages ? (found.publishedAt ?? null) : app.publishedAt,
          management: manages
            ? {
                isDraftNewer: found.isDraftNewer ?? false,
                holders: access?.holders ?? [],
                holderCount: access?.count ?? 0,
                publicly: found.publicly ?? null,
              }
            : null,
        },
      ];
    });
  });
  return { items, next: page.next };
}
