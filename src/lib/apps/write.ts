import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { normalizeBaseDescription, normalizeBaseName } from "@/lib/bases/rules";
import {
  changingBase,
  lockBase,
  type LockRefused,
  type Refused,
} from "@/lib/bases/shared";
import { withActingAccount } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { isSymbolName } from "@/lib/symbols/library";
import { normalizeSymbolColor } from "@/lib/symbols/rules";
import { lockPlace } from "@/lib/places";
import { recordChange } from "@/lib/sync";
import { checkAppAddress } from "./address-rules";
import {
  bytesOf,
  copyViews,
  EMPTY_APP,
  findGaps,
  MAX_VIEWS_BYTES,
  pictureVersion,
  readApp,
  refusedGaps,
  showApp,
  type AppDocument,
  type AppGap,
  type AppIssue,
  type AppViews,
} from "./format";
import {
  selectApp,
  selectAppVersion,
  selectDraft,
  withGaps,
  type BaseApp,
  type BaseAppDraft,
  type ManagedApp,
} from "./read";
import { loadAppSource } from "./source";
import { buildPage, type AppPageInput, type AppPageRefusal } from "./templates";

/**
 * Building and publishing apps, with project.manage in the base while it is not archived. What an app is called
 * counts at once and has a version of its own, so that it does not get in the way of whoever builds the draft.
 *
 * Locks are taken in the order base, app or draft, views, accounts.
 */

export type Base = { workspaceId: string; baseId: string };

/** What others see of the app beside its content, as text to compare it by. Null while it is not published. */
export async function selectShown(
  client: PoolClient,
  baseId: string,
  appId: string,
): Promise<string | null> {
  const { rows } = await client.query<{ shown: string }>(
    `SELECT row(a.name, a.description, a.icon, a.color, a.position, a.shown_since, a.address)::text AS shown
       FROM published_base_app a WHERE a.base_id = $1 AND a.id = $2`,
    [baseId, appId],
  );
  return rows[0]?.shown ?? null;
}

/**
 * Records a change of an app. Unless it changes what others see, only those who manage the base hear of it. The
 * version tells of the draft alone: that of the app would tell others how often it was changed before.
 */
export async function recordApp(
  client: PoolClient,
  { workspaceId, baseId }: Base,
  appId: string,
  shownBefore: string | null,
  draftVersion: number | null = null,
  kind: "upsert" | "delete" = "upsert",
) {
  const isNoticed = (await selectShown(client, baseId, appId)) !== shownBefore;
  await recordChange(client, {
    workspaceId,
    projectId: baseId,
    objectType: isNoticed ? "base_app" : "base_app_draft",
    objectId: appId,
    kind,
    version: isNoticed ? null : draftVersion,
  });
}

export function toResult(app: ManagedApp): BaseApp {
  const result: BaseApp & { position?: string } = { ...app };
  delete result.position;
  return result;
}

export type InvalidApp =
  | { status: "invalid_document"; issues: AppIssue[] }
  /** The bindings that lead nowhere and did not do so before. */
  | { status: "invalid_bindings"; gaps: AppGap[] };

/** Reads a document that somebody sends. A symbol has to be one of the library, unless `stored` has it already. */
function checkDocument(
  input: unknown,
  stored: AppDocument,
):
  | { status: "ok"; app: AppDocument }
  | Extract<InvalidApp, { status: "invalid_document" }> {
  const read = readApp(input);
  if (!read.ok) return { status: "invalid_document", issues: read.issues };
  const known = new Set(stored.pages.map(({ symbol }) => symbol));
  const issues = read.app.pages.flatMap(({ id, symbol }, at): AppIssue[] =>
    symbol === undefined || isSymbolName(symbol) || known.has(symbol)
      ? []
      : [
          {
            pageId: id,
            blockId: null,
            path: `pages.${at}.symbol`,
            message: "Not a symbol of the library.",
          },
        ],
  );
  return issues.length > 0
    ? { status: "invalid_document", issues }
    : { status: "ok", app: read.app };
}

type Look = {
  name: string;
  description: string;
  icon: string | null;
  color: string | null;
};
type InvalidLook = {
  status:
    "invalid_name" | "invalid_description" | "unknown_icon" | "invalid_color";
};

/** Only what is given. */
function checkLook(
  input: Partial<Look>,
): { status: "ok"; look: Partial<Look> } | InvalidLook {
  const look: Partial<Look> = {};
  if (input.name !== undefined) {
    const name = normalizeBaseName(input.name);
    if (name === null) return { status: "invalid_name" };
    look.name = name;
  }
  if (input.description !== undefined) {
    const description = normalizeBaseDescription(input.description);
    if (description === null) return { status: "invalid_description" };
    look.description = description;
  }
  if (input.icon !== undefined) {
    if (input.icon !== null && !isSymbolName(input.icon))
      return { status: "unknown_icon" };
    look.icon = input.icon;
  }
  if (input.color !== undefined) {
    look.color = input.color && normalizeSymbolColor(input.color);
    if (input.color !== null && !look.color) return { status: "invalid_color" };
  }
  return { status: "ok", look };
}

const positionIn = (
  client: PoolClient,
  baseId: string,
  appId: string,
  behind: string | null,
) =>
  positionBehind(
    client,
    { table: "base_app", ownerColumn: "base_id", ownerId: baseId },
    appId,
    behind,
  );

/** Adds an app behind another one, null for the front. The caller holds the lock of the base. */
async function addApp(
  client: PoolClient,
  base: Base,
  { name, description, icon, color }: Look,
  document: AppDocument,
  behind: string | null,
  showsAtSignIn = true,
): Promise<BaseApp> {
  const { workspaceId, baseId } = base;
  const id = randomUUID();
  await client.query(
    `INSERT INTO base_app (id, workspace_id, base_id, name, description, icon, color, position, shows_at_sign_in)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      id,
      workspaceId,
      baseId,
      name,
      description,
      icon,
      color,
      await positionIn(client, baseId, id, behind),
      showsAtSignIn,
    ],
  );
  await client.query(
    "INSERT INTO base_app_draft (id, workspace_id, base_id, document) VALUES ($1, $2, $3, $4)",
    [id, workspaceId, baseId, JSON.stringify(document)],
  );
  const app = (await selectApp(client, baseId, id))!;
  await recordApp(client, base, id, null, app.management.draftVersion);
  return toResult(app);
}

export type CreateBaseAppResult =
  | { status: "created"; app: BaseApp }
  | InvalidLook
  | InvalidApp
  | AppPageRefusal
  /** locked, restricted: only for a template with views that the base does not have yet. */
  | Refused;

/**
 * Adds an app behind all others, without pages unless a document is given or a template for the first one. It is not
 * published.
 */
export async function createBaseApp(
  actor: Actor,
  baseId: string,
  input: Partial<Look> & { name: string } & (
      | { document?: unknown; page?: undefined }
      | { document?: undefined; page: AppPageInput }
    ),
): Promise<CreateBaseAppResult> {
  const checked = checkLook(input);
  if (checked.status !== "ok") return checked;
  return changingBase<CreateBaseAppResult>(actor, async (client) => {
    const base = await lockBase(client, baseId);
    if (base.status !== "ok") return base;
    let { document: sent = EMPTY_APP } = input;
    if (input.page) {
      const built = await buildPage(client, actor, baseId, input.page);
      if (built.status !== "ok") return built;
      sent = { ...EMPTY_APP, pages: [built.page] };
    }
    const document = checkDocument(sent, EMPTY_APP);
    if (document.status !== "ok") return document;
    const source = await loadAppSource(client, baseId, null, [document.app], {
      holds: true,
    });
    const gaps = refusedGaps(document.app, EMPTY_APP, source);
    if (gaps.length > 0) return { status: "invalid_bindings", gaps };
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM base_app WHERE base_id = $1 ORDER BY position DESC, id DESC LIMIT 1",
      [baseId],
    );
    const app = await addApp(
      client,
      { workspaceId: base.workspaceId, baseId },
      { description: "", icon: null, color: null, name: "", ...checked.look },
      document.app,
      rows[0]?.id ?? null,
    );
    return { status: "created", app };
  });
}

export type DuplicateBaseAppResult =
  | { status: "created"; app: BaseApp }
  | { status: "invalid_name" }
  | LockRefused;

/** Adds a copy of the draft directly behind its app, under another name. It is not published. */
export async function duplicateBaseApp(
  actor: Actor,
  baseId: string,
  appId: string,
  input: { name: string },
): Promise<DuplicateBaseAppResult> {
  const name = normalizeBaseName(input.name);
  if (name === null) return { status: "invalid_name" };
  return withActingAccount<DuplicateBaseAppResult>(actor, async (client) => {
    const base = await lockBase(client, baseId);
    if (base.status !== "ok") return base;
    const original = await selectApp(client, baseId, appId);
    const draft = original && (await selectDraft(client, baseId, appId));
    if (!draft) return { status: "not_found" };
    const app = await addApp(
      client,
      { workspaceId: base.workspaceId, baseId },
      { ...original, name },
      draft.document,
      original.id,
      original.management.showsAtSignIn,
    );
    return { status: "created", app };
  });
}

export type ChangeBaseAppResult =
  | { status: "changed"; app: BaseApp }
  /** invalid_after: the app itself or none of this base. address_taken: by any other app of the instance. */
  | {
      status:
        | "invalid_after"
        | "invalid_address"
        | "reserved_address"
        | "address_taken";
    }
  | InvalidLook
  | LockRefused
  | VersionConflict;

/**
 * Changes what the app is called and looks like, its address and its place. It counts at once, also for a published one.
 * A former name in the address goes on leading to the app, and no other app gets it.
 */
export async function changeBaseApp(
  actor: Actor,
  baseId: string,
  appId: string,
  change: Partial<Look> & {
    /** The version the change is based on. */
    version: number;
    /** The app to stand directly behind, null for the front. */
    after?: string | null;
    /** The name in its address, null for none. */
    address?: string | null;
    showsAtSignIn?: boolean;
  },
): Promise<ChangeBaseAppResult> {
  const checked = checkLook(change);
  if (checked.status !== "ok") return checked;
  let { address } = change;
  if (typeof address === "string") {
    const chosen = checkAppAddress(address);
    if (chosen.status !== "ok") return chosen;
    address = chosen.address;
  }
  return withActingAccount<ChangeBaseAppResult>(actor, async (client) => {
    const base = await lockBase(client, baseId);
    if (base.status !== "ok") return base;
    const before = await selectApp(client, baseId, appId);
    if (!before) return { status: "not_found" };
    const conflict = await lockVersion(
      client,
      "base_app",
      before.id,
      change.version,
    );
    if (conflict) return conflict;
    let position: string | null = before.position;
    if (change.after !== undefined) {
      position = await positionIn(
        client,
        baseId,
        before.id,
        change.after?.toLowerCase() ?? null,
      );
      if (position === null) return { status: "invalid_after" };
    }
    if (address && address !== before.address) {
      const { rows } = await client.query<{ held: boolean }>(
        "SELECT app.hold_app_address($1, $2) AS held",
        [before.id, address],
      );
      if (!rows[0]!.held) return { status: "address_taken" };
    }
    const shown = await selectShown(client, baseId, before.id);
    const { look } = checked;
    await client.query(
      `UPDATE base_app SET name = COALESCE($2::text, name), description = COALESCE($3::text, description),
              icon = CASE WHEN $4::boolean THEN $5::text ELSE icon END,
              color = CASE WHEN $6::boolean THEN $7::text ELSE color END, position = $8::numeric,
              address = $9::text, shows_at_sign_in = $10::boolean
        WHERE id = $1`,
      [
        before.id,
        look.name ?? null,
        look.description ?? null,
        look.icon !== undefined,
        look.icon ?? null,
        look.color !== undefined,
        look.color ?? null,
        position,
        address === undefined ? before.address : address,
        change.showsAtSignIn ?? before.management.showsAtSignIn,
      ],
    );
    const app = (await selectApp(client, baseId, before.id))!;
    if (app.management.version !== before.management.version) {
      const { workspaceId } = base;
      await recordApp(client, { workspaceId, baseId }, app.id, shown);
    }
    return { status: "changed", app: toResult(app) };
  });
}

/**
 * Locks the draft in the version that the actor knows. Nobody deletes a table or a field of the base meanwhile, and
 * those who write entries do not wait.
 */
async function lockDraft(
  client: PoolClient,
  baseId: string,
  appId: string,
  version: number,
): Promise<
  | { status: "ok"; base: Base; id: string; document: AppDocument }
  | LockRefused
  | VersionConflict
> {
  const base = await lockBase(client, baseId, "FOR SHARE");
  if (base.status !== "ok") return base;
  const app = await selectApp(client, baseId, appId);
  if (!app) return { status: "not_found" };
  const { id } = app;
  const conflict = await lockVersion(client, "base_app_draft", id, version);
  if (conflict) return conflict;
  const { document } = (await selectDraft(client, baseId, id))!;
  const { workspaceId } = base;
  return { status: "ok", base: { workspaceId, baseId }, id, document };
}

export type SaveBaseAppDraftResult =
  { status: "saved"; draft: BaseAppDraft } | LockRefused | VersionConflict;

async function writeDraft(
  client: PoolClient,
  base: Base,
  appId: string,
  version: number,
  document: AppDocument,
): Promise<Extract<SaveBaseAppDraftResult, { status: "saved" }>> {
  await client.query(
    "UPDATE base_app_draft SET document = $2::jsonb WHERE id = $1",
    [appId, JSON.stringify(document)],
  );
  const { baseId } = base;
  const draft = await withGaps(
    client,
    baseId,
    appId,
    (await selectDraft(client, baseId, appId))!,
  );
  if (draft.version !== version) {
    const shown = await selectShown(client, baseId, appId);
    await recordApp(client, base, appId, shown, draft.version);
  }
  return { status: "saved", draft };
}

/** Replaces the draft. Every new binding has to lead somewhere, one that is stored already may stay as it is. */
export function saveBaseAppDraft(
  actor: Actor,
  baseId: string,
  appId: string,
  input: { version: number; document: unknown },
): Promise<SaveBaseAppDraftResult | InvalidApp> {
  const { version } = input;
  return withActingAccount<SaveBaseAppDraftResult | InvalidApp>(
    actor,
    async (client) => {
      const locked = await lockDraft(client, baseId, appId, version);
      if (locked.status !== "ok") return locked;
      const { base, id, document: stored } = locked;
      const checked = checkDocument(input.document, stored);
      if (checked.status !== "ok") return checked;
      const source = await loadAppSource(
        client,
        baseId,
        id,
        [stored, checked.app],
        { holds: true },
      );
      const gaps = refusedGaps(checked.app, stored, source);
      if (gaps.length > 0) return { status: "invalid_bindings", gaps };
      return writeDraft(client, base, id, version, checked.app);
    },
  );
}

/** Makes a published version the draft again, with whatever in it leads nowhere by now. It is not published by that. */
export function restoreBaseAppVersion(
  actor: Actor,
  baseId: string,
  appId: string,
  number: number,
  input: { /** Of the draft. */ version: number },
): Promise<SaveBaseAppDraftResult> {
  const { version } = input;
  return withActingAccount<SaveBaseAppDraftResult>(actor, async (client) => {
    const locked = await lockDraft(client, baseId, appId, version);
    if (locked.status !== "ok") return locked;
    const { base, id } = locked;
    const restored = await selectAppVersion(client, baseId, id, number);
    if (!restored) return { status: "not_found" };
    return writeDraft(client, base, id, version, restored.document);
  });
}

/**
 * The last publication, and whether publishing this document with these copies would give the same: the names of the
 * entries are taken from the tables as they are now, and so is the picture behind the sign-in. One that is gone gives
 * nothing new to publish. Null while there is none.
 */
export async function compareWithLast(
  client: PoolClient,
  baseId: string,
  appId: string,
  document: AppDocument,
  views: AppViews,
  picture: number | null,
): Promise<{ number: number; same: boolean } | null> {
  const { rows } = await client.query<{ number: number; same: boolean }>(
    `SELECT v.number, v.document = $2::jsonb AND v.views = $3::jsonb
              AND v.names = app.app_entry_names($4, $2::jsonb, $3::jsonb)
              AND ($5::integer IS NULL OR v.sign_in_file_version IS NOT DISTINCT FROM $5::integer) AS same
       FROM base_app_version v WHERE v.app_id = $1 ORDER BY v.number DESC LIMIT 1`,
    [appId, JSON.stringify(document), JSON.stringify(views), baseId, picture],
  );
  return rows[0] ?? null;
}

/** What is looked at again under the locks of publishing. Something other than null stops it and is the result. */
export type PublishCheck<R> = (
  client: PoolClient,
  publication: { appId: string; document: AppDocument; views: AppViews },
) => Promise<R | null>;

export type PublishBaseAppResult =
  | {
      status: "published";
      app: BaseApp;
      /** False when the draft, its views and the fields that name its entries are as they were published last. */
      isNew: boolean;
      /** What in it leads nowhere, which nobody else gets to see. */
      gaps: AppGap[];
    }
  /** The views it names have more than MAX_VIEWS_BYTES of settings. */
  | { status: "views_too_large" }
  /** Everybody on the internet would see what is new, so a token does not publish a public app. */
  | { status: "is_public" }
  | LockRefused
  | VersionConflict;

/**
 * Shows the draft to everybody who may use the app, with a copy of the views it names and with the fields whose
 * values are the names of its entries from then on.
 */
export function publishBaseApp<Stopped = never>(
  actor: Actor,
  baseId: string,
  appId: string,
  input: { /** Of the draft. */ version: number },
  check?: PublishCheck<Stopped>,
): Promise<PublishBaseAppResult | Stopped> {
  return withActingAccount<PublishBaseAppResult | Stopped>(
    actor,
    async (client) => {
      // Access is changed under this lock, so none is given between the check and the publication.
      if (check) await lockPlace(client, baseId);
      const locked = await lockDraft(client, baseId, appId, input.version);
      if (locked.status !== "ok") return locked;
      const { base, id, document } = locked;
      const { rows } = await client.query<{ may: boolean }>(
        "SELECT app.may_publish_app($1) AS may",
        [id],
      );
      if (!rows[0]!.may) return { status: "is_public" };
      const source = await loadAppSource(client, baseId, id, [document], {
        holds: true,
      });
      const gaps = findGaps(document, source);
      const views = copyViews(document, source.views, source.tables);
      if (bytesOf(views) > MAX_VIEWS_BYTES)
        return { status: "views_too_large" };

      const stopped = await check?.(client, { appId: id, document, views });
      if (stopped) return stopped;

      const [app, copies] = [document, views].map((it) => JSON.stringify(it));
      const picture = pictureVersion(document, source);
      const last = await compareWithLast(
        client,
        baseId,
        id,
        document,
        views,
        picture,
      );
      if (!last?.same) {
        const before = await selectShown(client, baseId, id);
        await client.query(
          `INSERT INTO base_app_version
           (app_id, workspace_id, base_id, number, document, views, names, shown, shown_since,
            sign_in_file_version)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::integer, $5::jsonb, $6::jsonb,
                 app.app_entry_names($3::uuid, $5::jsonb, $6::jsonb), $7::jsonb,
                 COALESCE((SELECT v.shown_since FROM base_app_version v
                            WHERE v.app_id = $1::uuid AND v.number = $4::integer - 1 AND v.shown = $7::jsonb), now()),
                 $8::integer)`,
          [
            id,
            base.workspaceId,
            baseId,
            (last?.number ?? 0) + 1,
            app,
            copies,
            JSON.stringify(showApp({ app: document, views })),
            picture,
          ],
        );
        await recordApp(client, base, id, before);
      }
      const published = (await selectApp(client, baseId, id))!;
      return {
        status: "published",
        app: toResult(published),
        isNew: !last?.same,
        gaps,
      };
    },
  );
}
