import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { UUID } from "@/lib/bases/shared";
import { resolveBaseViewOptions } from "@/lib/bases/view-options";
import { withActingAccount } from "@/lib/db";
import { clientHasPlacePermission } from "@/lib/permissions";
import { knownSymbol } from "@/lib/symbols/library";
import { entryActor, instant, type EntryActor } from "@/lib/tasks/sql";
import {
  appViewsSchema,
  findGaps,
  readApp,
  showApp,
  withoutGaps,
  type AppDocument,
  type AppGap,
  type AppViews,
  type PublishedApp,
} from "./format";
import { loadAppSource } from "./source";

/**
 * Apps over the tables of a base. Whoever sees the base uses those that are published, and learns of nothing else.
 * Building, publishing and everything about a draft or a version needs project.manage in the base. Those who have
 * access to the app itself get it from use.ts.
 */

export type BaseApp = {
  id: string;
  baseId: string;
  name: string;
  /** Plain text, empty when there is none. */
  description: string;
  /** A name of the library of symbols. */
  icon: string | null;
  /** #rrggbb. */
  color: string | null;
  /** Its name in /a/<name>, null while only its id stands there. */
  address: string | null;
  /** Since when it is what others see of it now, null while it is not published. */
  publishedAt: string | null;
  /** Null for whoever does not manage the base. */
  management: {
    /** Of everything here but the content. */
    version: number;
    /** Whether the sign-in at its address shows name, icon and color to everybody. */
    showsAtSignIn: boolean;
    draftVersion: number;
    /** The number of the version in use. */
    published: number | null;
    createdAt: string;
    createdBy: string | null;
    createdByToken: string | null;
    /** Of the same as version. */
    updatedAt: string;
    updatedBy: string | null;
    updatedByToken: string | null;
  } | null;
};
type Row = BaseApp & { position: string };

const COLUMNS =
  'a.id, a.base_id AS "baseId", a.name, a.description, a.icon, a.color, a.address, a.position::text AS position';
const SHOWN = `SELECT ${COLUMNS}, ${instant("a.shown_since")} AS "publishedAt", NULL AS management
  FROM published_base_app a WHERE a.base_id = $1`;
const MANAGED = `SELECT ${COLUMNS}, ${instant("v.shown_since")} AS "publishedAt",
       json_build_object(
         'version', a.version, 'showsAtSignIn', a.shows_at_sign_in, 'draftVersion', d.version, 'published', v.number,
         'createdAt', ${instant("a.created_at")}, 'createdBy', a.created_by, 'createdByToken', a.created_by_token,
         'updatedAt', ${instant("a.updated_at")}, 'updatedBy', a.updated_by, 'updatedByToken', a.updated_by_token
       ) AS management
  FROM base_app a
  JOIN base_app_draft d ON d.id = a.id
  LEFT JOIN LATERAL (SELECT x.number, x.shown_since FROM base_app_version x
                      WHERE x.app_id = a.id ORDER BY x.number DESC LIMIT 1) v ON true
 WHERE a.base_id = $1`;

const toApp = ({
  id,
  baseId,
  name,
  description,
  icon,
  color,
  address,
  publishedAt,
  management,
}: Row): BaseApp => ({
  id,
  baseId,
  name,
  description,
  icon: knownSymbol(icon),
  color,
  address,
  publishedAt,
  management,
});

/** What the actor may of the apps of the base; null when it does not see the base. */
export async function reachOf(
  client: PoolClient,
  baseId: string,
): Promise<"uses" | "manages" | null> {
  const may = (permission: "project.view" | "project.manage") =>
    clientHasPlacePermission(client, "base", baseId, permission);
  if (!(await may("project.view"))) return null;
  return (await may("project.manage")) ? "manages" : "uses";
}

async function selectRow(
  client: PoolClient,
  baseId: string,
  appId: string,
  reach: "uses" | "manages",
): Promise<Row | null> {
  if (!UUID.test(appId)) return null;
  const { rows } = await client.query<Row>(
    `${reach === "manages" ? MANAGED : SHOWN} AND a.id = $2`,
    [baseId, appId],
  );
  return rows[0] ?? null;
}

/** For whoever manages the base; null when it has no such app. */
export const selectApp = async (
  client: PoolClient,
  baseId: string,
  appId: string,
): Promise<ManagedApp | null> => {
  const row = await selectRow(client, baseId, appId, "manages");
  return row && { ...(toApp(row) as ManagedApp), position: row.position };
};
export type ManagedApp = BaseApp & {
  management: NonNullable<BaseApp["management"]>;
  position: string;
};

export type BaseAppCursor = { position: string; id: string };
export type BaseAppPage = {
  items: BaseApp[];
  /** Where the next page starts; null on the last page. */
  next: BaseAppCursor | null;
};

/** The apps of the base in their order; null when it does not exist for the actor. */
export function listBaseApps(
  actor: Actor,
  baseId: string,
  input: { limit: number; after: BaseAppCursor | null },
): Promise<BaseAppPage | null> {
  return withActingAccount(actor, async (client) => {
    const reach = await reachOf(client, baseId);
    if (!reach) return null;
    // One extra row tells whether another page follows.
    const { rows } = await client.query<Row>(
      `${reach === "manages" ? MANAGED : SHOWN}
          AND ($2::numeric IS NULL OR (a.position, a.id) > ($2::numeric, $3::uuid))
        ORDER BY a.position, a.id LIMIT $4`,
      [
        baseId,
        input.after?.position ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map(toApp),
      next:
        last && rows.length > input.limit
          ? { position: last.position, id: last.id }
          : null,
    };
  });
}

/** Null when the app does not exist for the actor, also when it is just not published. */
export function getBaseApp(
  actor: Actor,
  baseId: string,
  appId: string,
): Promise<BaseApp | null> {
  return withActingAccount(actor, async (client) => {
    const reach = await reachOf(client, baseId);
    const row = reach && (await selectRow(client, baseId, appId, reach));
    return row && toApp(row);
  });
}

/** A stored document in the latest version. Only a release before the one that wrote it cannot read it. */
export function storedApp(document: unknown): AppDocument {
  const read = readApp(document);
  if (read.ok) return read.app;
  throw new Error(
    `A stored app cannot be read: ${JSON.stringify(read.issues[0])}`,
  );
}

/**
 * The published app as whoever sees its base gets it, null when there is none for the actor. A grant of the app counts
 * for nothing here, only in openApp. Everybody gets it without
 * fixed values and conditions, which only the server applies, and without what leads nowhere. Who manages the base
 * also gets what is held back from others. The views are only for how it looks: without their conditions nobody may
 * read entries by them.
 */
export function openBaseApp(
  actor: Actor,
  baseId: string,
  appId: string,
): Promise<({ details: BaseApp } & PublishedApp) | null> {
  return withActingAccount(actor, async (client) => {
    const reach = await reachOf(client, baseId);
    const row = reach && (await selectRow(client, baseId, appId, reach));
    if (!row) return null;
    const { rows } = await client.query<{ app: unknown; views: unknown }>(
      reach === "manages"
        ? `SELECT v.document AS app, v.views FROM base_app_version v
            WHERE v.app_id = $1 AND v.base_id = $2 ORDER BY v.number DESC LIMIT 1`
        : `SELECT a.shown -> 'app' AS app, a.shown -> 'views' AS views FROM published_base_app a
            WHERE a.id = $1 AND a.base_id = $2`,
      [appId, baseId],
    );
    if (!rows[0]) return null;
    const all = {
      app: storedApp(rows[0].app),
      views: appViewsSchema.parse(rows[0].views),
    };
    const shown = reach === "manages" ? showApp(all, () => true) : all;
    const source = await loadAppSource(client, baseId, appId, [shown.app], {
      copies: shown.views,
    });
    const { app, views } = withoutGaps(shown, findGaps(shown.app, source));
    const resolved = Object.entries(views).map(([id, view]) => {
      const { options } = resolveBaseViewOptions(
        view.options,
        source.tables.get(view.tableId)!,
        view.presentation,
      );
      return [id, { ...view, options }] as const;
    });
    return {
      details: toApp(row),
      app,
      views: Object.fromEntries(resolved),
    };
  });
}

/** What only those who manage the base read. Others hear the same of every app. */
async function forManagers<T>(
  actor: Actor,
  baseId: string,
  read: (client: PoolClient) => Promise<T | null>,
): Promise<T | { status: "not_found" | "forbidden" }> {
  return withActingAccount(actor, async (client) => {
    const reach = await reachOf(client, baseId);
    if (reach === "uses") return { status: "forbidden" as const };
    return (reach && (await read(client))) ?? { status: "not_found" as const };
  });
}

export type BaseAppDraft = {
  document: AppDocument;
  version: number;
  updatedAt: string;
  updatedBy: string | null;
  updatedByToken: string | null;
  /** What in it leads nowhere. */
  gaps: AppGap[];
};

export async function selectDraft(
  client: PoolClient,
  baseId: string,
  appId: string,
): Promise<Omit<BaseAppDraft, "gaps"> | null> {
  if (!UUID.test(appId)) return null;
  const { rows } = await client.query<
    Omit<BaseAppDraft, "gaps" | "document"> & { document: unknown }
  >(
    `SELECT d.document, d.version, ${instant("d.updated_at")} AS "updatedAt",
            d.updated_by AS "updatedBy", d.updated_by_token AS "updatedByToken"
       FROM base_app_draft d WHERE d.id = $1 AND d.base_id = $2`,
    [appId, baseId],
  );
  return rows[0] ? { ...rows[0], document: storedApp(rows[0].document) } : null;
}

export const withGaps = async (
  client: PoolClient,
  baseId: string,
  appId: string,
  draft: Omit<BaseAppDraft, "gaps">,
): Promise<BaseAppDraft> => ({
  ...draft,
  gaps: findGaps(
    draft.document,
    await loadAppSource(client, baseId, appId, [draft.document]),
  ),
});

export const getBaseAppDraft = (
  actor: Actor,
  baseId: string,
  appId: string,
): Promise<
  { status: "ok"; draft: BaseAppDraft } | { status: "not_found" | "forbidden" }
> =>
  forManagers(actor, baseId, async (client) => {
    const draft = await selectDraft(client, baseId, appId);
    return (
      draft && {
        status: "ok" as const,
        draft: await withGaps(client, baseId, appId, draft),
      }
    );
  });

export type BaseAppVersion = {
  /** Rises with every publication. */
  number: number;
  publishedAt: string;
  publishedBy: EntryActor;
};
const VERSION_COLUMNS = `v.number, ${instant("v.created_at")} AS "publishedAt", ${entryActor("v")} AS "publishedBy"`;

/** The published versions of an app, the last one first. after is the number of a version. */
export const listBaseAppVersions = (
  actor: Actor,
  baseId: string,
  appId: string,
  input: { limit: number; after: number | null },
): Promise<
  | { status: "ok"; items: BaseAppVersion[]; next: number | null }
  | { status: "not_found" | "forbidden" }
> =>
  forManagers(actor, baseId, async (client) => {
    if (!(await selectRow(client, baseId, appId, "manages"))) return null;
    const { rows } = await client.query<BaseAppVersion>(
      `SELECT ${VERSION_COLUMNS} FROM base_app_version v
        WHERE v.app_id = $1 AND ($2::integer IS NULL OR v.number < $2)
        ORDER BY v.number DESC LIMIT $3`,
      [appId, input.after, input.limit + 1],
    );
    const items = rows.slice(0, input.limit);
    return {
      status: "ok" as const,
      items,
      next: rows.length > input.limit ? items.at(-1)!.number : null,
    };
  });

/** One version as it was published, and what in it leads nowhere by now. */
export type BaseAppVersionContent = BaseAppVersion & {
  document: AppDocument;
  views: AppViews;
  gaps: AppGap[];
};

export async function selectAppVersion(
  client: PoolClient,
  baseId: string,
  appId: string,
  number: number,
): Promise<Omit<BaseAppVersionContent, "gaps"> | null> {
  if (!UUID.test(appId)) return null;
  const { rows } = await client.query<
    BaseAppVersion & { document: unknown; views: unknown }
  >(
    `SELECT ${VERSION_COLUMNS}, v.document, v.views FROM base_app_version v
      WHERE v.app_id = $1 AND v.base_id = $2 AND v.number = $3`,
    [appId, baseId, number],
  );
  return rows[0]
    ? {
        ...rows[0],
        document: storedApp(rows[0].document),
        views: appViewsSchema.parse(rows[0].views),
      }
    : null;
}

export const getBaseAppVersion = (
  actor: Actor,
  baseId: string,
  appId: string,
  number: number,
): Promise<
  | { status: "ok"; version: BaseAppVersionContent }
  | { status: "not_found" | "forbidden" }
> =>
  forManagers(actor, baseId, async (client) => {
    const version = await selectAppVersion(client, baseId, appId, number);
    if (!version) return null;
    const { document, views: copies } = version;
    const source = await loadAppSource(client, baseId, appId, [document], {
      copies,
    });
    return {
      status: "ok" as const,
      version: { ...version, gaps: findGaps(document, source) },
    };
  });
