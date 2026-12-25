import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { comparedAs } from "@/lib/bases/entry";
import type { NumberFormat } from "@/lib/bases/fields";
import { UUID } from "@/lib/bases/shared";
import { resolveBaseViewOptions } from "@/lib/bases/view-options";
import { withActingAccount } from "@/lib/db";
import type { BaseFieldType } from "@/lib/fields/value";
import { personSql, type EntryActor } from "@/lib/tasks/sql";
import { drawnBlock, drawnView } from "./draft-shape";
import type { AppOption } from "./entries";
import {
  copyViews,
  findGaps,
  withoutGaps,
  type AppBlock,
  type AppDocument,
  type AppGap,
  type AppSource,
  type PublishedApp,
} from "./format";
import { reachOf, selectDraft } from "./read";
import { loadAppSource } from "./source";
import type { OpenAppBlock, OpenAppField, OpenAppPage } from "./use";

/**
 * The stored draft of an app in the form in which its blocks are drawn, with what publishing it now would leave out. Only
 * for those who manage the base and only with a session: a token gets what an app that does not exist gets.
 */

export type LoadedDraft = {
  baseId: string;
  timeZone: string;
  changedBy: EntryActor;
  document: AppDocument;
  version: number;
  gaps: AppGap[];
  /** What would be published, without what leads nowhere. Holds conditions, so it stays on the server. */
  kept: PublishedApp;
  source: AppSource;
};

/** Null when the app is not there in this workspace or the actor may not see its draft. */
export async function loadDraft(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  appId: string,
): Promise<LoadedDraft | null> {
  if (actor.tokenId || !UUID.test(workspaceId) || !UUID.test(appId)) {
    return null;
  }
  const { rows } = await client.query<Pick<LoadedDraft, "baseId" | "timeZone">>(
    `SELECT a.base_id AS "baseId", b.time_zone AS "timeZone" FROM base_app a JOIN base b ON b.id = a.base_id
      WHERE a.id = $1 AND a.workspace_id = $2 AND a.deleted_at IS NULL`,
    [appId, workspaceId],
  );
  const found = rows[0];
  if (!found || (await reachOf(client, found.baseId)) !== "manages") {
    return null;
  }
  const draft = await selectDraft(client, found.baseId, appId);
  if (!draft) return null;
  const { rows: changes } = await client.query<{ changedBy: EntryActor }>(
    `SELECT json_build_object(
       'type', CASE WHEN d.updated_by_token IS NULL THEN 'account' ELSE 'agent' END,
       'tokenName', (SELECT k.name FROM api_token k WHERE k.id = d.updated_by_token),
       'account', ${personSql("d.updated_by")}) AS "changedBy"
       FROM base_app_draft d WHERE d.id = $1`,
    [appId],
  );
  const { document, version } = draft;
  const live = await loadAppSource(client, found.baseId, appId, [document]);
  const views = copyViews(document, live.views, live.tables);
  const source = { ...live, views: new Map(Object.entries(views)) };
  const gaps = findGaps(document, source);
  return {
    ...found,
    changedBy: changes[0]!.changedBy,
    document,
    version,
    gaps,
    // A grant that is gone hides a part from others, not from who manages the base.
    kept: withoutGaps(
      { app: document, views },
      gaps.filter(({ part }) => part !== "grant"),
    ),
    source,
  };
}

/** What a view in a block of the draft draws, null when it cannot be drawn. */
export function viewOf(
  { kept, source }: LoadedDraft,
  { viewId }: Extract<AppBlock, { type: "view" }>,
) {
  const view = kept.views[viewId];
  const table = view && source.tables.get(view.tableId);
  if (!view || !table) return null;
  const { options } = resolveBaseViewOptions(
    view.options,
    table,
    view.presentation,
  );
  const drawn = drawnView(view, options, table.fields);
  return (
    drawn && {
      ...drawn,
      name: view.name,
      presentation: view.presentation,
      tableId: view.tableId,
      filter: options.filter,
    }
  );
}

/** Fields that say whose an entry is, anywhere in the app. */
const ownFields = ({ pages }: AppDocument) =>
  new Set(
    pages.flatMap((page) =>
      [...(page.kind === "list" ? [page] : []), ...page.blocks].flatMap(
        (part) => ("own" in part ? (part.own ?? []) : []),
      ),
    ),
  );

export function drawnBlocks(
  loaded: LoadedDraft,
  page: AppDocument["pages"][number],
  nameOf: (id: string) => string = () => "",
) {
  const { kept, source } = loaded;
  const left = kept.app.pages.find(({ id }) => id === page.id);
  const tableId = page.kind === "list" ? page.tableId : undefined;
  return (left?.blocks ?? []).flatMap((block) => {
    // The table of a view is that of its view, of a field the one of the page.
    const table =
      block.type === "view"
        ? kept.views[block.viewId]?.tableId
        : block.type === "form"
          ? block.tableId
          : tableId;
    const find = (of: string | undefined, id: string) =>
      source.tables.get(of ?? table!)?.fields.find((field) => field.id === id);
    const drawn = drawnBlock(block, tableId, {
      view: (one) => viewOf(loaded, one),
      field: find,
      nameOf,
      fixed: ownFields(loaded.document),
    });
    return drawn ? [drawn] : [];
  });
}

/** Where a block of the draft is, also one that is not drawn. */
export type DraftPlace = Pick<
  AppBlock,
  "id" | "type" | "x" | "y" | "w" | "h" | "background"
> & {
  pageId: string;
  /** Whether something of it leads nowhere, see gaps. */
  gap: boolean;
};

export type AppEditorDraft = {
  version: number;
  /** Who stored it last. */
  changedBy: EntryActor;
  timeZone: string;
  document: AppDocument;
  /** Every page of the draft, with the blocks that can be drawn alone. */
  pages: OpenAppPage[];
  places: DraftPlace[];
  fields: Record<string, OpenAppField>;
  gaps: AppGap[];
};

type Look = {
  id: string;
  name: string;
  type: BaseFieldType;
  format: NumberFormat | null;
};

/** As app.app_field_looks and app.shown_version tell the fields. */
async function fieldLooks(
  client: PoolClient,
  loaded: LoadedDraft,
  named: ReadonlySet<string>,
  changed: ReadonlySet<string>,
): Promise<Record<string, OpenAppField>> {
  const ids = [...named];
  const { rows } = await client.query<Look>(
    `SELECT f.id, f.name, f.type,
            CASE WHEN o.number_format IS NOT NULL
                   THEN jsonb_strip_nulls(jsonb_build_object('kind', o.number_format, 'currency', o.currency))
                 ELSE COALESCE(m.result -> 'of', m.result) -> 'format' END AS format
       FROM base_field f
       LEFT JOIN base_lookup k ON k.field_id = f.id
       LEFT JOIN base_field o ON o.id = COALESCE(k.target_field_id, f.id)
       LEFT JOIN base_formula m ON m.field_id = o.id
      WHERE f.id = ANY ($1::uuid[])`,
    [ids],
  );
  const { rows: options } = await client.query<AppOption & { fieldId: string }>(
    `SELECT id, field_id AS "fieldId", name, color FROM base_field_option
      WHERE field_id = ANY ($1::uuid[]) AND active ORDER BY position, id`,
    [[...changed]],
  );
  const types = new Map(
    [...loaded.source.tables.values()].flatMap(({ fields }) =>
      fields.map((field) => [field.id, field] as const),
    ),
  );
  return Object.fromEntries(
    rows.map(({ id, name, type, format }) => {
      const shape = types.get(id);
      const valueType =
        (type === "lookup" || type === "formula") && shape
          ? comparedAs(shape)?.type
          : undefined;
      const read = valueType ?? type;
      const look: OpenAppField = { name, type };
      if (valueType) look.valueType = valueType;
      if (
        read === "number" &&
        format &&
        (format.kind === "currency" || format.kind === "percent")
      ) {
        look.format = format;
      }
      if (
        changed.has(id) &&
        (type === "single_select" || type === "multi_select")
      ) {
        look.options = options
          .filter(({ fieldId }) => fieldId === id)
          .map(({ id, name, color }) => ({ id, name, color }));
      }
      return [id, look];
    }),
  );
}

async function drawDraft(
  client: PoolClient,
  loaded: LoadedDraft,
): Promise<AppEditorDraft> {
  const { document, version, changedBy, timeZone, gaps, kept } = loaded;
  const formIds = document.pages.flatMap(({ blocks }) =>
    blocks.flatMap((block) =>
      block.type === "form" ? block.fields.map(({ fieldId }) => fieldId) : [],
    ),
  );
  const { rows } = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM base_field WHERE id = ANY ($1::uuid[])",
    [formIds],
  );
  const names = new Map(rows.map(({ id, name }) => [id, name]));
  const named = new Set<string>();
  const changed = new Set<string>();
  const pages = document.pages.map((page): OpenAppPage => {
    const blocks: OpenAppBlock[] = [];
    for (const drawn of drawnBlocks(loaded, page, (id) => names.get(id)!)) {
      blocks.push(drawn.block);
      drawn.named.forEach((id) => named.add(id));
      drawn.changed.forEach((id) => changed.add(id));
    }
    const { id, name, symbol, kind } = page;
    const shown: OpenAppPage = { id, name, kind, blocks };
    if (symbol !== undefined) shown.symbol = symbol;
    const left = kept.app.pages.find((one) => one.id === page.id);
    if (left?.kind === "list" && left.subtitleFieldId) {
      shown.subtitleFieldId = left.subtitleFieldId;
      named.add(left.subtitleFieldId);
    }
    return shown;
  });
  return {
    version,
    changedBy,
    timeZone,
    document,
    gaps,
    pages,
    places: document.pages.flatMap((page) =>
      page.blocks.map(({ id, type, x, y, w, h, background }) => ({
        pageId: page.id,
        id,
        type,
        x,
        y,
        w,
        h,
        background,
        gap: gaps.some(({ blockId }) => blockId === id),
      })),
    ),
    fields: await fieldLooks(client, loaded, named, changed),
  };
}

/** Null when the app is not there for the actor in this workspace, also when it may only use it. */
export function getAppEditorDraft(
  actor: Actor,
  workspaceId: string,
  appId: string,
): Promise<AppEditorDraft | null> {
  return withActingAccount(actor, async (client) => {
    const loaded = await loadDraft(client, actor, workspaceId, appId);
    return loaded && drawDraft(client, loaded);
  });
}
