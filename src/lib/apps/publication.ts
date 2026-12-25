import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { UUID } from "@/lib/bases/shared";
import { withActingAccount } from "@/lib/db";
import { selectAllGrants, type AppGrant } from "./access";
import { drawDraft, loadDraft, type AppEditorDraft } from "./draft";
import {
  addedBy,
  expand,
  readableNames,
  readersOf,
  readsOf,
  tellAdded,
  toPublication,
  type EntriesReason,
  type Exposure,
  type Origin,
  type Publication,
  type Told,
  type Through,
} from "./exposure";
import {
  appViewsSchema,
  bytesOf,
  findGaps,
  MAX_VIEWS_BYTES,
  pictureVersion,
  withoutGaps,
  type AppDocument,
  type AppGap,
  type AppViews,
} from "./format";
import {
  listBaseAppVersions,
  reachOf,
  selectAppVersion,
  storedApp,
  type BaseAppVersion,
} from "./read";
import { loadAppSource } from "./source";
import {
  compareWithLast,
  publishBaseApp,
  restoreBaseAppVersion,
  type PublishBaseAppResult,
  type SaveBaseAppDraftResult,
} from "./write";

/**
 * Publishing from the editor and the earlier versions, only for those who manage the base and only with a session.
 * Everybody else hears what is said of an app that does not exist.
 */

/** Who newly reads or changes something: everybody with access to the app, or the holders of these grants. */
export type AppAudience =
  | "all"
  | {
      grantId: string;
      kind: AppGrant["holder"]["kind"];
      /** Null for a group that the actor does not see. */
      name: string | null;
    }[];

export type AppPreviewWay =
  | { kind: "value" | "name" | "form" }
  /** Its values come out through this field: looked up, read by its formula or naming linked entries. */
  | {
      kind: Through["kind"];
      through: { fieldId: string; name: string; tableName: string };
    };

export type AppPreviewField = {
  fieldId: string;
  name: string;
  ways: AppPreviewWay[];
  /** It reads things that who manages this base does not see. */
  hiddenSources: boolean;
  audience: AppAudience;
};
/** A field can stand twice when others get it in other ways. */
export type AppPreviewTable = {
  tableId: string;
  name: string;
  fields: AppPreviewField[];
};
export type AppPreviewEntries = {
  tableId: string;
  tableName: string;
  pageId: string;
  pageName: string;
  /** Null for the list of the page. */
  blockId: string | null;
  reason: EntriesReason;
  audience: AppAudience;
};

export type AppPublicationPreview = {
  /** Of the draft. */
  version: number;
  /** Of all that was looked at. publishAppFromEditor takes it. */
  token: string;
  /** False when publishing would change nothing. */
  hasChanges: boolean;
  /** How many grants the app has, also of those who see the base anyway. */
  grantCount: number;
  visible: AppPreviewTable[];
  /** By the grants that allow changing. */
  writable: AppPreviewTable[];
  /** Where more entries are read than before. */
  entries: AppPreviewEntries[];
  /** What will be missing from the published app. */
  gaps: AppGap[];
  /** Whether the sign-in at the address of the app will look different. */
  signInChanges: boolean;
  viewsTooLarge: boolean;
};

type OriginRow = Origin & {
  id: string;
  name: string;
  tableName: string;
  tableId: string;
  type: string;
  hidden: boolean;
  /** Whether a reader of the app may not read it, although who manages the base does. */
  restricted: boolean;
};

/** Of these fields and of all that they read from, as far as the actor sees it. */
async function loadOrigins(
  client: PoolClient,
  baseId: string,
  ids: string[],
): Promise<Map<string, OriginRow>> {
  const { rows: seenRows } = await client.query<{ id: string }>(
    "SELECT app.places_with_permission('project.view') AS id",
  );
  const seen = new Set([baseId, ...seenRows.map(({ id }) => id)]);
  const found = new Map<string, OriginRow>();
  const asked = new Set<string>();
  const references = (row: OriginRow) => [
    ...(row.lookupOf ? [row.lookupOf] : []),
    ...(row.formulaUses ?? []),
    ...(row.link?.firstFieldId ? [row.link.firstFieldId] : []),
  ];
  let wanted = [...new Set(ids)];
  while (wanted.length > 0) {
    wanted.forEach((id) => asked.add(id));
    const { rows } = await client.query<{
      id: string;
      name: string;
      tableId: string;
      tableName: string;
      baseId: string;
      link: {
        tableId: string;
        baseId: string;
        firstFieldId: string | null;
      } | null;
      lookupOf: string | null;
      uses: string[] | null;
      bases: string[] | null;
      type: string;
      restricted: boolean;
    }>(
      `SELECT f.id, f.name, f.table_id AS "tableId", t.name AS "tableName", f.base_id AS "baseId",
              (SELECT json_build_object('tableId', o.table_id, 'baseId', o.base_id, 'firstFieldId',
                        (SELECT n.id FROM base_field n WHERE n.table_id = o.table_id
                          ORDER BY n.position, n.id LIMIT 1))
                 FROM base_link l CROSS JOIN LATERAL (
                   SELECT CASE f.id WHEN l.field_id THEN l.target_table_id ELSE l.table_id END AS table_id,
                          CASE f.id WHEN l.field_id THEN l.target_base_id ELSE l.base_id END AS base_id) o
                WHERE f.id IN (l.field_id, l.target_field_id) AND l.target_kind = 'entry') AS link,
              k.target_field_id AS "lookupOf",
              (SELECT json_agg(u.used_field_id ORDER BY u.used_field_id)
                 FROM base_formula_use u WHERE u.field_id = f.id) AS uses,
              m.bases, f.type,
              f.lacks
                OR f.type IN ('link', 'lookup') AND NOT EXISTS (
                  SELECT 1 FROM base_link l
                   WHERE COALESCE(f.link_field_id, f.id) IN (l.field_id, l.target_field_id)
                     AND CASE COALESCE(f.link_field_id, f.id) WHEN l.field_id THEN l.target_base_id
                              ELSE l.base_id END = $2::uuid)
                OR EXISTS (SELECT 1 FROM base_field d WHERE d.id = k.target_field_id AND d.lacks)
                OR EXISTS (SELECT 1 FROM base_formula x
                            WHERE x.field_id = COALESCE(k.target_field_id, f.id)
                              AND NOT x.bases <@ ARRAY[$2::uuid]) AS restricted
         FROM base_field f
         JOIN base_table t ON t.id = f.table_id
         LEFT JOIN base_lookup k ON k.field_id = f.id
         LEFT JOIN base_formula m ON m.field_id = f.id
        WHERE f.id = ANY ($1::uuid[])`,
      [wanted, baseId],
    );
    for (const row of rows) {
      const { link } = row;
      found.set(row.id, {
        id: row.id,
        name: row.name,
        tableId: row.tableId,
        tableName: row.tableName,
        ...(link && {
          link: {
            tableId: link.tableId,
            sameBase: link.baseId === baseId,
            firstFieldId: link.firstFieldId,
          },
        }),
        ...(row.lookupOf && { lookupOf: row.lookupOf }),
        ...(row.uses && { formulaUses: row.uses }),
        type: row.type,
        restricted: row.restricted,
        hidden:
          !!row.bases?.some((id) => !seen.has(id)) ||
          (!!link && !link.firstFieldId),
      });
    }
    wanted = [
      ...new Set(rows.flatMap(({ id }) => references(found.get(id)!))),
    ].filter((id) => !asked.has(id));
  }
  for (const row of found.values()) {
    if (references(row).some((id) => !found.has(id))) row.hidden = true;
  }
  return found;
}

async function loadPublication(
  client: PoolClient,
  baseId: string,
  appId: string,
  document: AppDocument,
  views: AppViews,
  names: Record<string, string>,
  side: "before" | "after",
): Promise<Publication> {
  const source = await loadAppSource(client, baseId, appId, [document], {
    copies: views,
  });
  return toPublication({ app: document, views, names, source }, side);
}

/** The accounts that have the permission in the base without any grant. */
async function selectHaving(
  client: PoolClient,
  baseId: string,
  permission: "project.view" | "project.edit",
) {
  const { rows } = await client.query<{ id: string }>(
    "SELECT app.accounts_with_permission($1, $2) AS id",
    [baseId, permission],
  );
  return new Set(rows.map(({ id }) => id));
}

/**
 * Everybody who may come to the app by its grants as they are now, members of groups one by one. The actor sees every
 * group of an app that it manages.
 */
async function loadReaders(
  client: PoolClient,
  baseId: string,
  appId: string,
  grants: AppGrant[],
) {
  const { rows } = await client.query<{ grantId: string; account: string }>(
    `SELECT g.id AS "grantId", COALESCE(g.user_id, m.user_id) AS account
       FROM base_app_access g LEFT JOIN account_group_member m ON m.group_id = g.group_id
      WHERE g.app_id = $1 AND COALESCE(g.user_id, m.user_id) IS NOT NULL
      ORDER BY 2, 1`,
    [appId],
  );
  const accounts = Map.groupBy(rows, ({ grantId }) => grantId);
  return readersOf(
    grants.map(({ id, level, holder }) => ({
      id,
      level,
      kind: holder.kind,
      accounts: accounts.get(id)?.map(({ account }) => account) ?? [],
    })),
    await selectHaving(client, baseId, "project.view"),
    await selectHaving(client, baseId, "project.edit"),
  );
}

const keyOfAudience = (audience: AppAudience) =>
  audience === "all" ? "all" : audience.map(({ grantId }) => grantId).join();

/** What publishing this document with these copies would show and let change that the last version does not. */
async function buildPreview(
  client: PoolClient,
  baseId: string,
  appId: string,
  version: number,
  document: AppDocument,
  views: AppViews,
): Promise<AppPublicationPreview> {
  const { rows: names } = await client.query<{
    names: Record<string, string>;
  }>("SELECT app.app_entry_names($1, $2::jsonb, $3::jsonb) AS names", [
    baseId,
    JSON.stringify(document),
    JSON.stringify(views),
  ]);
  const after = await loadPublication(
    client,
    baseId,
    appId,
    document,
    views,
    names[0]!.names,
    "after",
  );
  const picture = pictureVersion(document, after.source);
  const last = await compareWithLast(
    client,
    baseId,
    appId,
    document,
    views,
    picture,
  );
  const { rows: stored } = await client.query<{
    document: unknown;
    views: unknown;
    names: Record<string, string>;
    picture: number | null;
  }>(
    `SELECT document, views, names, sign_in_file_version AS picture FROM base_app_version
      WHERE app_id = $1 ORDER BY number DESC LIMIT 1`,
    [appId],
  );
  const before = stored[0]
    ? await loadPublication(
        client,
        baseId,
        appId,
        storedApp(stored[0].document),
        appViewsSchema.parse(stored[0].views),
        stored[0].names,
        "before",
      )
    : null;

  const grants = await selectAllGrants(client, appId);
  const readers = await loadReaders(client, baseId, appId, grants);
  const named = new Set(
    document.pages.flatMap((page) =>
      [page, ...page.blocks].flatMap(({ visibleTo = [] }) => visibleTo),
    ),
  );
  const origins = await loadOrigins(
    client,
    baseId,
    [before, after].flatMap((one) =>
      one
        ? [
            ...Object.values(one.names),
            ...readsOf(one, () => true).uses.map(({ fieldId }) => fieldId),
          ]
        : [],
    ),
  );
  const typeOf = (id: string) => origins.get(id)?.type;
  const coming = { ...after, names: readableNames(after.names, typeOf) };
  const former = before && {
    ...before,
    names: readableNames(before.names, typeOf),
    unsure: new Set(
      [...origins.values()].flatMap((one) => (one.restricted ? one.id : [])),
    ),
  };
  const exposed = (
    publication: Publication | null,
    grantIds: string[],
  ): Exposure =>
    publication
      ? expand(
          readsOf(
            publication,
            ({ visibleTo }) =>
              visibleTo === undefined ||
              visibleTo.some((id) => grantIds.includes(id)),
          ),
          origins,
          publication.names,
        )
      : { windows: [], uses: [] };
  const known = new Map<string, ReturnType<typeof addedBy>>();
  const added = (grantIds: string[]) => {
    const key = grantIds.join();
    const found =
      known.get(key) ??
      addedBy(exposed(coming, grantIds), exposed(former, grantIds));
    known.set(key, found);
    return found;
  };
  // What is the same as the last version shows nothing new, although before and after are judged differently.
  const news = last?.same
    ? { visible: [], writable: [], windows: [] }
    : tellAdded(added, readers, named);
  /** In the order of the list of access. */
  const audienceOf = (grantIds: Told<unknown>["grantIds"]): AppAudience =>
    grantIds === "all"
      ? "all"
      : grants
          .filter(({ id }) => grantIds.includes(id))
          .map(({ id, holder }) => ({
            grantId: id,
            kind: holder.kind,
            name: holder.kind === "invitation" ? holder.email : holder.name,
          }));

  const tablesOf = (write: boolean): AppPreviewTable[] => {
    const fields = new Map<string, AppPreviewField & { tableId: string }>();
    const tables = new Map<string, string>();
    for (const { item, grantIds } of write ? news.writable : news.visible) {
      const audience = audienceOf(grantIds);
      const origin = origins.get(item.fieldId);
      if (!origin) continue;
      tables.set(origin.tableId, origin.tableName);
      const key = JSON.stringify([item.fieldId, keyOfAudience(audience)]);
      const field = fields.get(key) ?? {
        tableId: origin.tableId,
        fieldId: item.fieldId,
        name: origin.name,
        ways: [],
        hiddenSources: origin.hidden,
        audience,
      };
      fields.set(key, field);
      const { through, way } = item;
      const by = through && origins.get(through.fieldId);
      field.ways.push(
        through && by
          ? {
              kind: through.kind,
              through: {
                fieldId: through.fieldId,
                name: by.name,
                tableName: by.tableName,
              },
            }
          : { kind: way },
      );
    }
    const inOrder = <T>(all: T[], keyOf: (item: T) => string) =>
      all.sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
    return inOrder([...tables], ([id, name]) => `${name} ${id}`).map(
      ([tableId, name]) => ({
        tableId,
        name,
        fields: inOrder(
          [...fields.values()].filter((field) => field.tableId === tableId),
          (field) =>
            `${field.name} ${field.fieldId} ${keyOfAudience(field.audience)}`,
        ).map(({ fieldId, name, ways, hiddenSources, audience }) => ({
          fieldId,
          name,
          ways: inOrder(ways, (way) => JSON.stringify(way)),
          hiddenSources,
          audience,
        })),
      }),
    );
  };

  const { rows: tableNames } = await client.query<{
    id: string;
    name: string;
  }>("SELECT id, name FROM base_table WHERE base_id = $1", [baseId]);
  const tableName = new Map(tableNames.map(({ id, name }) => [id, name]));
  const entries = news.windows
    .map(({ item: { tableId, pageId, blockId, reason }, grantIds }) => ({
      tableId,
      tableName: tableName.get(tableId) ?? "",
      pageId,
      pageName: document.pages.find(({ id }) => id === pageId)!.name,
      blockId,
      reason,
      audience: audienceOf(grantIds),
    }))
    .sort((a, b) =>
      `${a.pageId} ${a.blockId} ${a.reason}`.localeCompare(
        `${b.pageId} ${b.blockId} ${b.reason}`,
      ),
    );

  const told = {
    version,
    hasChanges: !last?.same,
    grantCount: grants.length,
    visible: tablesOf(false),
    writable: tablesOf(true),
    entries,
    gaps: findGaps(document, after.source),
    signInChanges:
      !last?.same &&
      JSON.stringify([document.signIn, picture]) !==
        JSON.stringify([before?.app.signIn, stored[0]?.picture ?? null]),
    viewsTooLarge: bytesOf(views) > MAX_VIEWS_BYTES,
  };
  const token = createHash("sha256")
    .update(
      JSON.stringify([
        told,
        document,
        views,
        after.names,
        picture,
        last?.number,
        grants.map(({ id, level }) => [id, level]),
        readers,
      ]),
    )
    .digest("hex");
  return { ...told, token };
}

type Managed = { baseId: string; isArchived: boolean };

/** Null when the app is not there in this workspace or the actor does not manage it with a session. */
async function selectManaged(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  appId: string,
): Promise<Managed | null> {
  if (actor.tokenId || !UUID.test(workspaceId) || !UUID.test(appId)) {
    return null;
  }
  const { rows } = await client.query<Managed>(
    `SELECT a.base_id AS "baseId", b.archived_at IS NOT NULL AS "isArchived"
       FROM base_app a JOIN base b ON b.id = a.base_id
      WHERE a.id = $1 AND a.workspace_id = $2 AND a.deleted_at IS NULL`,
    [appId, workspaceId],
  );
  const found = rows[0];
  return found && (await reachOf(client, found.baseId)) === "manages"
    ? found
    : null;
}
const findManaged = (actor: Actor, workspaceId: string, appId: string) =>
  withActingAccount(actor, (client) =>
    selectManaged(client, actor, workspaceId, appId),
  );

export type PreviewAppPublicationResult =
  | { status: "ok"; preview: AppPublicationPreview }
  | { status: "version_conflict"; currentVersion: number }
  | { status: "archived" | "not_found" };

export function previewAppPublication(
  actor: Actor,
  workspaceId: string,
  appId: string,
  version: number,
): Promise<PreviewAppPublicationResult> {
  return withActingAccount<PreviewAppPublicationResult>(
    actor,
    async (client) => {
      const found = await selectManaged(client, actor, workspaceId, appId);
      if (!found) return { status: "not_found" };
      if (found.isArchived) return { status: "archived" };
      const draft = await loadDraft(client, actor, workspaceId, appId);
      if (!draft) return { status: "not_found" };
      if (draft.version !== version) {
        return { status: "version_conflict", currentVersion: draft.version };
      }
      const preview = await buildPreview(
        client,
        draft.baseId,
        appId,
        version,
        draft.document,
        Object.fromEntries(draft.source.views),
      );
      return { status: "ok", preview };
    },
  );
}

export type PublishFromEditorResult =
  | PublishBaseAppResult
  /** Not published: the preview that the token was taken from no longer holds. */
  | { status: "changed"; preview: AppPublicationPreview }
  | { status: "not_found" };

/** Publishes the draft as long as the preview of it is still the one of `token`. */
export async function publishAppFromEditor(
  actor: Actor,
  workspaceId: string,
  appId: string,
  { version, token }: { version: number; token: string },
): Promise<PublishFromEditorResult> {
  const found = await findManaged(actor, workspaceId, appId);
  if (!found) return { status: "not_found" };
  return publishBaseApp<{
    status: "changed";
    preview: AppPublicationPreview;
  }>(actor, found.baseId, appId, { version }, async (client, publication) => {
    const { appId: id, document, views } = publication;
    const preview = await buildPreview(
      client,
      found.baseId,
      id,
      version,
      document,
      views,
    );
    return preview.token === token ? null : { status: "changed", preview };
  });
}

/** Whether publishing now would show others something else than the version in use. */
export type AppPublicationState = "never" | "unchanged" | "changed";

export function getAppPublicationState(
  actor: Actor,
  workspaceId: string,
  appId: string,
): Promise<AppPublicationState | null> {
  return withActingAccount(actor, async (client) => {
    const draft = await loadDraft(client, actor, workspaceId, appId);
    if (!draft) return null;
    const last = await compareWithLast(
      client,
      draft.baseId,
      appId,
      draft.document,
      Object.fromEntries(draft.source.views),
      pictureVersion(draft.document, draft.source),
    );
    return last ? (last.same ? "unchanged" : "changed") : "never";
  });
}

/** The versions of the app, the last one first. after is the number of a version. */
export async function listAppEditorVersions(
  actor: Actor,
  workspaceId: string,
  appId: string,
  input: { limit: number; after: number | null },
): Promise<
  | { status: "ok"; items: BaseAppVersion[]; next: number | null }
  | { status: "not_found" }
> {
  const found = await findManaged(actor, workspaceId, appId);
  if (!found) return { status: "not_found" };
  const listed = await listBaseAppVersions(actor, found.baseId, appId, input);
  return listed.status === "ok" ? listed : { status: "not_found" };
}

export type AppEditorVersion = BaseAppVersion &
  Pick<
    AppEditorDraft,
    "timeZone" | "document" | "pages" | "places" | "fields" | "gaps"
  >;

/** One version in the form of the draft in the editor, drawn with the copies of its views. */
export function getAppEditorVersion(
  actor: Actor,
  workspaceId: string,
  appId: string,
  number: number,
): Promise<AppEditorVersion | null> {
  return withActingAccount(actor, async (client) => {
    const found = await selectManaged(client, actor, workspaceId, appId);
    const version =
      found && (await selectAppVersion(client, found.baseId, appId, number));
    if (!found || !version) return null;
    const { document, views, publishedAt, publishedBy } = version;
    const source = await loadAppSource(
      client,
      found.baseId,
      appId,
      [document],
      {
        copies: views,
      },
    );
    const gaps = findGaps(document, source);
    const { rows } = await client.query<{ timeZone: string }>(
      `SELECT time_zone AS "timeZone" FROM base WHERE id = $1`,
      [found.baseId],
    );
    const { timeZone, pages, places, fields } = await drawDraft(client, {
      baseId: found.baseId,
      timeZone: rows[0]!.timeZone,
      changedBy: publishedBy,
      document,
      version: number,
      gaps,
      kept: withoutGaps(
        { app: document, views },
        gaps.filter(({ part }) => part !== "grant"),
      ),
      source,
    });
    return {
      number,
      publishedAt,
      publishedBy,
      timeZone,
      document,
      pages,
      places,
      fields,
      gaps,
    };
  });
}

/** Makes a version the draft again, based on `version` of the draft. */
export async function restoreAppEditorVersion(
  actor: Actor,
  workspaceId: string,
  appId: string,
  number: number,
  input: { version: number },
): Promise<SaveBaseAppDraftResult> {
  const found = await findManaged(actor, workspaceId, appId);
  if (!found) return { status: "not_found" };
  return restoreBaseAppVersion(actor, found.baseId, appId, number, input);
}
