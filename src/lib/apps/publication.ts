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
  readersOf,
  readsOf,
  tellAdded,
  type Exposure,
  type Publication,
  type Told,
} from "./exposure";
import {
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
  loadCompared,
  NO_PUBLIC_NEWS,
  selectLastContent,
  tellPublicNews,
  toEntries,
  toTables,
  type AppAudience,
  type AppPreviewEntries,
  type AppPreviewTable,
  type AppPublicNews,
} from "./preview-parts";
import {
  listBaseAppVersions,
  reachOf,
  selectAppVersion,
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
  /** What everybody newly reads on the internet, null while the app is not public. */
  publicly: AppPublicNews | null;
  /** Whether everybody who sends a form can change that again. */
  hasEditLinks: boolean;
  /** What will be missing from the published app. */
  gaps: AppGap[];
  /** Whether the sign-in at the address of the app will look different. */
  signInChanges: boolean;
  viewsTooLarge: boolean;
};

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
  const content = { app: document, views, names: names[0]!.names };
  const former = await selectLastContent(client, appId);
  const { after, before, origins } = await loadCompared(client, baseId, appId, {
    after: content,
    before: former,
  });
  const picture = pictureVersion(document, after.source);
  const last = await compareWithLast(
    client,
    baseId,
    appId,
    document,
    views,
    picture,
  );

  const grants = await selectAllGrants(client, appId);
  const readers = await loadReaders(client, baseId, appId, grants);
  const named = new Set(
    document.pages.flatMap((page) =>
      [page, ...page.blocks].flatMap(({ visibleTo = [] }) => visibleTo),
    ),
  );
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
      addedBy(exposed(after, grantIds), exposed(before, grantIds));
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

  const { rows: open } = await client.query<{ hasEditLinks: boolean }>(
    'SELECT edit_links AS "hasEditLinks" FROM base_app_public WHERE app_id = $1',
    [appId],
  );
  const publicly =
    open.length === 0
      ? null
      : last?.same
        ? NO_PUBLIC_NEWS
        : await tellPublicNews(client, baseId, appId, {
            after: content,
            before: former,
          });

  const told = {
    version,
    hasChanges: !last?.same,
    grantCount: grants.length,
    visible: toTables(news.visible, origins, audienceOf),
    writable: toTables(news.writable, origins, audienceOf),
    entries: await toEntries(
      client,
      baseId,
      news.windows,
      document,
      audienceOf,
    ),
    publicly,
    hasEditLinks: open[0]?.hasEditLinks ?? false,
    gaps: findGaps(document, after.source),
    signInChanges:
      !last?.same &&
      JSON.stringify([document.signIn, picture]) !==
        JSON.stringify([before?.app.signIn, former?.picture ?? null]),
    viewsTooLarge: bytesOf(views) > MAX_VIEWS_BYTES,
  };
  const token = createHash("sha256")
    .update(
      JSON.stringify([
        told,
        document,
        views,
        content.names,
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
