import type { PoolClient } from "pg";
import {
  baseViewOptionsSchema,
  type BaseViewOptions,
} from "@/lib/bases/view-options";
import { loadViewSource } from "@/lib/bases/views";
import {
  MAX_SIGN_IN_PICTURE_BYTES,
  namedViews,
  SIGN_IN_PICTURE_TYPES,
  type AppBlock,
  type AppDocument,
  type AppSource,
  type AppView,
  type AppViews,
} from "./format";

/** What the base offers of the things that apps over it name. */

type ViewRow = AppView & { id: string };

/** The shared views of the base alone: nobody else could see what a personal one shows. */
async function selectViews(
  client: PoolClient,
  baseId: string,
  apps: AppDocument[],
  holds: boolean,
): Promise<Map<string, AppView>> {
  const { rows } = await client.query<ViewRow>(
    `SELECT id, table_id AS "tableId", name, presentation, options FROM base_view
      WHERE base_id = $1 AND shared AND id = ANY ($2::uuid[]) ORDER BY id ${holds ? "FOR SHARE" : ""}`,
    [baseId, apps.flatMap(namedViews)],
  );
  return new Map(
    rows.map(({ id, options, ...view }) => [
      id,
      { ...view, options: baseViewOptionsSchema.parse(options) },
    ]),
  );
}

const blocksOf = <T extends AppBlock["type"]>(apps: AppDocument[], type: T) =>
  apps.flatMap(({ pages }) =>
    pages.flatMap(({ blocks }) =>
      blocks.filter(
        (block): block is Extract<AppBlock, { type: T }> => block.type === type,
      ),
    ),
  );

/** Those of the app that the documents name. */
async function selectGrants(
  client: PoolClient,
  appId: string,
  apps: AppDocument[],
): Promise<Set<string>> {
  const named = apps.flatMap(({ pages }) =>
    pages.flatMap((page) =>
      [page, ...page.blocks].flatMap(({ visibleTo = [] }) => visibleTo),
    ),
  );
  if (named.length === 0) return new Set();
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM app.known_app_grants($1, $2::uuid[]) AS g (id)",
    [appId, [...new Set(named)]],
  );
  return new Set(rows.map(({ id }) => id));
}

/**
 * The files of the base that the sign-in can show. One that still waits for the virus scan is there for whoever has
 * sent it, and shown to others once it is released.
 */
async function selectPictures(
  client: PoolClient,
  baseId: string,
  apps: AppDocument[],
): Promise<Map<string, number>> {
  const named = apps.flatMap(({ signIn }) =>
    signIn?.background.kind === "file" ? [signIn.background.fileId] : [],
  );
  if (named.length === 0) return new Map();
  const { rows } = await client.query<{ id: string; version: number }>(
    `SELECT f.id, f.version FROM file f JOIN file_version v ON v.file_id = f.id AND v.number = f.version
      WHERE f.id = ANY ($2::uuid[]) AND f.place_id = $1 AND f.deleted_at IS NULL AND v.scan_state <> 'blocked'
        AND v.content_type = ANY ($3::text[]) AND v.size <= $4`,
    [baseId, named, SIGN_IN_PICTURE_TYPES, MAX_SIGN_IN_PICTURE_BYTES],
  );
  return new Map(rows.map(({ id, version }) => [id, version]));
}

/**
 * As the actor sees it. With copies the views are these, else those of the base, which `holds` keeps as they are
 * until the transaction ends. Tables and fields are held by the lock of the base. An app that is not there yet,
 * without an id, has no grants.
 */
export async function loadAppSource(
  client: PoolClient,
  baseId: string,
  appId: string | null,
  apps: AppDocument[],
  { copies, holds = false }: { copies?: AppViews; holds?: boolean } = {},
): Promise<AppSource> {
  const views = copies
    ? new Map(Object.entries(copies))
    : await selectViews(client, baseId, apps, holds);
  const forms = blocksOf(apps, "form");
  const shown = blocksOf(apps, "view");
  const lists = apps.flatMap(({ pages }) =>
    pages.flatMap((page) => (page.kind === "list" ? [page] : [])),
  );

  const { rows: links } = await client.query<{ id: string; tableId: string }>(
    `SELECT f.id, t.id AS "tableId"
       FROM base_field f
       JOIN base_link l ON f.id IN (l.field_id, l.target_field_id)
       JOIN base_table t ON t.id = CASE WHEN l.field_id = f.id THEN l.target_table_id ELSE l.table_id END
      WHERE f.id = ANY ($2::uuid[]) AND t.base_id = $1`,
    [
      baseId,
      [
        ...[...lists, ...shown].flatMap(({ own }) =>
          own?.length === 2 ? [own[0]] : [],
        ),
        ...forms.flatMap(({ fields }) => fields.map(({ fieldId }) => fieldId)),
      ],
    ],
  );
  const named = [
    ...[...lists, ...forms, ...views.values()].map(({ tableId }) => tableId),
    ...links.map(({ tableId }) => tableId),
  ];
  const { rows: tables } = await client.query<{ id: string }>(
    "SELECT id FROM base_table WHERE base_id = $1 AND id = ANY ($2::uuid[]) ORDER BY id",
    [baseId, [...new Set(named)]],
  );
  const { rows: options } = await client.query<{ id: string; ids: string[] }>(
    `SELECT field_id AS id, json_agg(id) AS ids FROM base_field_option
      WHERE base_id = $1 AND field_id = ANY ($2::uuid[]) AND active GROUP BY field_id`,
    [
      baseId,
      forms.flatMap(({ presets = [] }) =>
        presets.map(({ fieldId }) => fieldId),
      ),
    ],
  );
  const { rows: demanded } = await client.query<{
    id: string;
    tableId: string;
  }>(
    `SELECT id, table_id AS "tableId" FROM base_field
      WHERE base_id = $1 AND table_id = ANY ($2::uuid[]) AND required AND default_value IS NULL ORDER BY position, id`,
    [baseId, [...new Set(forms.map(({ tableId }) => tableId))]],
  );
  const buttons = blocksOf(apps, "button");
  const { rows: rules } = buttons.length
    ? await client.query<{ rule: string; tableId: string }>(
        `SELECT rule, of_table AS "tableId" FROM base_button_rules($1)`,
        [baseId],
      )
    : { rows: [] };
  const pressed = buttons.flatMap(({ entryId }) => entryId ?? []);
  const { rows: entries } = pressed.length
    ? await client.query<{ id: string; tableId: string }>(
        `SELECT id, table_id AS "tableId" FROM base_entry WHERE base_id = $1 AND id = ANY ($2::uuid[])`,
        [baseId, pressed],
      )
    : { rows: [] };
  const choosable = new Map(options.map(({ id, ids }) => [id, new Set(ids)]));

  const filtered = Map.groupBy(
    [
      ...views.values(),
      ...shown.flatMap(({ viewId, filter }) => {
        const view = views.get(viewId);
        return view && filter
          ? [
              {
                tableId: view.tableId,
                options: baseViewOptionsSchema.parse({ filter }),
              },
            ]
          : [];
      }),
    ],
    ({ tableId }) => tableId,
  );
  const loaded: [
    string,
    NonNullable<ReturnType<AppSource["tables"]["get"]>>,
  ][] = [];
  for (const { id } of tables) {
    const all: BaseViewOptions[] =
      filtered.get(id)?.map(({ options }) => options) ?? [];
    const table = await loadViewSource(client, baseId, id, all);
    const required = demanded.filter(({ tableId }) => tableId === id);
    loaded.push([
      id,
      { ...table, choosable, demanded: new Set(required.map(({ id }) => id)) },
    ]);
  }
  return {
    tables: new Map(loaded),
    links: new Map(links.map(({ id, tableId }) => [id, tableId])),
    views,
    rules: new Map(rules.map(({ rule, tableId }) => [rule, tableId])),
    entries: new Map(entries.map(({ id, tableId }) => [id, tableId])),
    grants: appId ? await selectGrants(client, appId, apps) : new Set(),
    pictures: await selectPictures(client, baseId, apps),
  };
}
