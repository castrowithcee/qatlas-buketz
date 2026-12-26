import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { checkWritable, lockWritable } from "@/lib/pages/content-write";
import { pageSymbol, pageSymbolSql } from "@/lib/symbols/read";
import type { PageSymbol } from "@/lib/symbols/rules";
import { recordChange } from "@/lib/sync";
import {
  MAX_PAGE_VIEWS,
  type BaseProtection,
  type BaseViewPresentation,
} from "./rules";
import { PROTECTION, UUID } from "./shared";
import {
  baseViewOptionsSchema,
  type BaseViewOptions,
  type IgnoredBasePart,
} from "./view-options";
import {
  checkViewChange,
  checkViewOptions,
  resolveBaseOptions,
  type InvalidBaseViewOptions,
  type ResolvedBaseOptions,
} from "./views";

/**
 * A base as a page shows it, and the views made for one place on a page. Whoever sees the base reads
 * such a view, whoever may edit the page and sees the base makes and changes it. A copied block names
 * the view of the page it comes from: changing it there makes a new one. That a view belongs to
 * another page is all that is ever told of that page.
 */

export type BasePageView = {
  id: string;
  baseId: string;
  tableId: string;
  /** False when it came with a copied block: changing it makes a new one for this page. */
  ofPage: boolean;
  presentation: BaseViewPresentation;
  options: BaseViewOptions;
  version: number;
};

/** Null when the actor does not see the base. */
async function selectPageView(
  client: PoolClient,
  pageId: string,
  viewId: string,
): Promise<BasePageView | null> {
  if (!UUID.test(viewId)) return null;
  const { rows } = await client.query<BasePageView>(
    `SELECT id, base_id AS "baseId", table_id AS "tableId", COALESCE(page_id = $2, false) AS "ofPage",
            presentation, options, version
       FROM base_page_view WHERE id = $1`,
    [viewId, pageId],
  );
  return rows[0] ?? null;
}

/** As it opens for the actor on the page. Null when it does not see the page or the base. */
export async function resolveBasePageView(
  actor: Actor,
  pageId: string,
  viewId: string,
): Promise<({ view: BasePageView } & ResolvedBaseOptions) | null> {
  if (!UUID.test(pageId)) return null;
  const view = await withActingAccount(actor, async (client) => {
    const page = await client.query("SELECT 1 FROM page WHERE id = $1", [
      pageId,
    ]);
    return page.rowCount ? selectPageView(client, pageId, viewId) : null;
  });
  const resolved =
    view &&
    (await resolveBaseOptions(
      actor,
      view.baseId,
      view.tableId,
      view.options,
      view.presentation,
    ));
  return resolved && { view, ...resolved };
}

type Refusal =
  /** Of the page or the view. */
  | { status: "not_found" | "forbidden" }
  /** restricted, locked: the page is protected against changes. */
  | { status: "restricted" | "locked" | "unknown_table" | "too_many" }
  | InvalidBaseViewOptions;

export type CreateBasePageViewResult =
  { status: "created"; view: BasePageView } | Refusal;

async function insertView(
  client: PoolClient,
  pageId: string,
  input: Pick<BasePageView, "baseId" | "tableId" | "presentation" | "options">,
): Promise<CreateBasePageViewResult> {
  const page = await lockWritable(client, pageId);
  if (page.status !== "ok") return page;
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `base_page_view:${pageId.toLowerCase()}`,
  ]);
  const { rows } = await client.query<{ count: number }>(
    "SELECT app.count_base_page_views($1) AS count",
    [pageId],
  );
  if (rows[0]!.count >= MAX_PAGE_VIEWS) return { status: "too_many" };
  const id = randomUUID();
  await client.query(
    `INSERT INTO base_page_view (id, workspace_id, base_id, table_id, page_id, presentation, options)
     SELECT $1::uuid, t.workspace_id, t.base_id, t.id, $4::uuid, $5::text, $6::jsonb
       FROM base_table t WHERE t.id = $2 AND t.base_id = $3 AND t.workspace_id = $7`,
    [
      id,
      input.tableId,
      input.baseId,
      pageId,
      input.presentation,
      JSON.stringify(input.options),
      page.workspaceId,
    ],
  );
  const view = await selectPageView(client, pageId, id);
  // Gone meanwhile, or in another workspace.
  if (!view) return { status: "unknown_table" };
  await record(client, page.workspaceId, view);
  return { status: "created", view };
}

/** Only who sees the base learns of it, and nothing of the page. */
const record = (client: PoolClient, workspaceId: string, view: BasePageView) =>
  recordChange(client, {
    workspaceId,
    projectId: view.baseId,
    objectType: "base_page_view",
    objectId: view.id,
    kind: "upsert",
    version: view.version,
  });

const mayEdit = (actor: Actor, pageId: string) =>
  UUID.test(pageId)
    ? withActingAccount(actor, (client) => checkWritable(client, pageId))
    : ({ status: "not_found" } as const);

/** Makes a view for one place on the page, whose block then names it. */
export async function createBasePageView(
  actor: Actor,
  pageId: string,
  input: {
    baseId: string;
    tableId: string;
    presentation: BaseViewPresentation;
    options: unknown;
  },
): Promise<CreateBasePageViewResult> {
  const page = await mayEdit(actor, pageId);
  if (page.status !== "ok") return page;
  const { baseId, tableId, presentation } = input;
  if (!UUID.test(baseId) || !UUID.test(tableId)) {
    return { status: "unknown_table" };
  }
  const checked = await checkViewOptions(
    actor,
    baseId,
    tableId,
    input.options,
    presentation,
  );
  if (checked.status === "not_found") return { status: "unknown_table" };
  if (checked.status !== "ok") return checked;
  const { options } = checked;
  return withActingAccount(actor, (client) =>
    insertView(client, pageId, { baseId, tableId, presentation, options }),
  );
}

export type ChangeBasePageViewResult =
  | { status: "changed"; view: BasePageView }
  /** created: the view is that of another page, so there is a new one, which the block has to name. */
  | CreateBasePageViewResult
  | VersionConflict;

export async function changeBasePageView(
  actor: Actor,
  pageId: string,
  viewId: string,
  change: {
    version: number;
    presentation?: BaseViewPresentation;
    options?: unknown;
  },
): Promise<ChangeBasePageViewResult> {
  const page = await mayEdit(actor, pageId);
  if (page.status !== "ok") return page;
  const view = await withActingAccount(actor, (client) =>
    selectPageView(client, pageId, viewId),
  );
  if (!view) return { status: "not_found" };
  const checked = await checkViewChange(actor, view, change);
  if (checked.status !== "ok") return checked;
  const after = {
    presentation: change.presentation ?? view.presentation,
    options: checked.options,
  };
  return withActingAccount<ChangeBasePageViewResult>(actor, async (client) => {
    if (!view.ofPage) {
      return view.version === change.version
        ? insertView(client, pageId, { ...view, ...after })
        : { status: "version_conflict", currentVersion: view.version };
    }
    const locked = await lockWritable(client, pageId);
    if (locked.status !== "ok") return locked;
    // Its table was deleted, or the actor lost the base.
    if (!(await selectPageView(client, pageId, view.id))) {
      return { status: "not_found" };
    }
    const conflict = await lockVersion(
      client,
      "base_page_view",
      view.id,
      change.version,
    );
    if (conflict) return conflict;
    await client.query(
      "UPDATE base_page_view SET presentation = $2, options = $3::jsonb WHERE id = $1",
      [view.id, after.presentation, JSON.stringify(after.options)],
    );
    const changed = await selectPageView(client, pageId, view.id);
    if (!changed) return { status: "not_found" };
    if (changed.version !== change.version) {
      await record(client, locked.workspaceId, changed);
    }
    return { status: "changed", view: changed };
  });
}

/** What a block shows whoever reads the page. */
export type ShownBase = {
  base: {
    id: string;
    workspaceId: string;
    name: string;
    symbol: PageSymbol | null;
    archived: boolean;
    protection: BaseProtection;
  };
  /** Null for a base without a table. */
  table: { id: string; name: string } | null;
  /** default: none is named, or the one that is is not available. */
  view: {
    /** saved: a named view of the table. page: made for a place on a page. */
    kind: "default" | "saved" | "page";
    id: string | null;
    /** Only of a saved one. */
    name: string | null;
    version: number | null;
    presentation: BaseViewPresentation;
    /** As they apply now. */
    options: BaseViewOptions;
    /** What the table no longer offers of them. */
    ignored: IgnoredBasePart[];
  };
  /** The block names a view that is gone or that the actor does not see, without a difference. */
  viewUnavailable: boolean;
  /** Whether the actor may change entries. */
  canEdit: boolean;
  /** Whether it may make and change views for places on the page. */
  canChangeView: boolean;
};

type FoundView = {
  kind: "saved" | "page";
  id: string;
  tableId: string;
  name: string | null;
  presentation: BaseViewPresentation;
  options: BaseViewOptions;
  version: number;
};

/**
 * What the block with this base and view on the page shows the actor. It gives no access: null when
 * the actor does not see the base, whether it exists, lies in the trash or not. The entries are read
 * like everywhere else.
 */
export async function resolveShownBase(
  actor: Actor,
  pageId: string,
  { baseId, viewId }: { baseId: string; viewId?: string },
): Promise<ShownBase | null> {
  if (!UUID.test(baseId)) return null;
  const found = await withActingAccount(actor, async (client) => {
    const bases = await client.query<ShownBase["base"] & { canEdit: boolean }>(
      `SELECT b.id, b.workspace_id AS "workspaceId", b.name, ${pageSymbolSql("b.id")} AS symbol,
              b.archived_at IS NOT NULL AS archived, ${PROTECTION} AS protection,
              b.archived_at IS NULL AND app.base_refusal(b.id) IS NULL
                AND app.has_place_permission(b.id, 'project.edit') AS "canEdit"
         FROM base b WHERE b.id = $1`,
      [baseId],
    );
    const row = bases.rows[0];
    if (!row) return null;
    const { canEdit, symbol, ...base } = row;
    let named: FoundView | undefined;
    if (viewId !== undefined && UUID.test(viewId)) {
      const views = await client.query<FoundView>(
        `SELECT 'saved' AS kind, id, table_id AS "tableId", name, presentation, options, version
           FROM base_view WHERE id = $1 AND base_id = $2
         UNION ALL
         SELECT 'page', id, table_id, NULL, presentation, options, version
           FROM base_page_view WHERE id = $1 AND base_id = $2`,
        [viewId, baseId],
      );
      named = views.rows[0];
    }
    const tables = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM base_table WHERE base_id = $1 AND ($2::uuid IS NULL OR id = $2)
        ORDER BY position, id LIMIT 1`,
      [baseId, named?.tableId ?? null],
    );
    const page = UUID.test(pageId) ? await checkWritable(client, pageId) : null;
    return {
      base: { ...base, symbol: pageSymbol(symbol) },
      table: tables.rows[0] ?? null,
      canEdit,
      canChangeView: page?.status === "ok",
      named,
    };
  });
  if (!found) return null;
  const { named, table, ...rest } = found;
  const shown = named ?? {
    kind: "default" as const,
    id: null,
    name: null,
    version: null,
    presentation: "table" as const,
    options: baseViewOptionsSchema.parse({}),
  };
  const resolved =
    table &&
    (await resolveBaseOptions(
      actor,
      baseId,
      table.id,
      shown.options,
      shown.presentation,
    ));
  // Lost in between.
  if (table && !resolved) return null;
  const { kind, id, name, version, presentation } = shown;
  return {
    ...rest,
    table,
    view: {
      ...{ kind, id, name, version, presentation },
      options: resolved?.options ?? shown.options,
      ignored: resolved?.ignored ?? [],
    },
    viewUnavailable: viewId !== undefined && !named,
  };
}
