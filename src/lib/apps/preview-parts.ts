import type { PoolClient } from "pg";
import type { AppGrant } from "./access";
import {
  addedBy,
  expand,
  readableNames,
  readsOf,
  tellAdded,
  toPublication,
  type EntriesReason,
  type Exposure,
  type Origin,
  type Publication,
  type Told,
  type Through,
  type Use,
} from "./exposure";
import {
  appViewsSchema,
  showApp,
  withoutGaps,
  type AppDocument,
  type AppViews,
} from "./format";
import { storedApp } from "./read";
import { loadAppSource } from "./source";

/** What a preview tells of an app, before it is published and before it is made public. */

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

/** Those who get what is told, in the order of the list of access. */
type AudienceOf = (grantIds: Told<unknown>["grantIds"]) => AppAudience;

export type OriginRow = Origin & {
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
  { views, names }: { views: AppViews; names: Record<string, string> },
  side: "before" | "after",
): Promise<Publication> {
  const source = await loadAppSource(client, baseId, appId, [document], {
    copies: views,
  });
  return toPublication({ app: document, views, names, source }, side);
}

const keyOfAudience = (audience: AppAudience) =>
  audience === "all" ? "all" : audience.map(({ grantId }) => grantId).join();

/** What a version is made of. */
export type AppContent = Pick<Publication, "app" | "views" | "names">;

/** Of the version in use, null while nothing is published. */
export async function selectLastContent(
  client: PoolClient,
  appId: string,
): Promise<
  | (AppContent & {
      number: number;
      /** The version of the picture behind the sign-in. */
      picture: number | null;
    })
  | null
> {
  const { rows } = await client.query<{
    number: number;
    document: unknown;
    views: unknown;
    names: Record<string, string>;
    picture: number | null;
  }>(
    `SELECT number, document, views, names, sign_in_file_version AS picture FROM base_app_version
      WHERE app_id = $1 ORDER BY number DESC LIMIT 1`,
    [appId],
  );
  return rows[0]
    ? {
        number: rows[0].number,
        app: storedApp(rows[0].document),
        views: appViewsSchema.parse(rows[0].views),
        names: rows[0].names,
        picture: rows[0].picture,
      }
    : null;
}

/** Two versions in a form in which they can be compared, with what the fields of both read from. */
export async function loadCompared(
  client: PoolClient,
  baseId: string,
  appId: string,
  contents: { after: AppContent; before: AppContent | null },
): Promise<{
  after: Publication;
  before: Publication | null;
  origins: Map<string, OriginRow>;
}> {
  const { after: coming, before: former } = contents;
  const load = ({ app, ...content }: AppContent, side: "before" | "after") =>
    loadPublication(client, baseId, appId, app, content, side);
  const after = await load(coming, "after");
  const before = former && (await load(former, "before"));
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
  return {
    after: { ...after, names: readableNames(after.names, typeOf) },
    before: before && {
      ...before,
      names: readableNames(before.names, typeOf),
      unsure: new Set(
        [...origins.values()].flatMap((one) => (one.restricted ? one.id : [])),
      ),
    },
    origins,
  };
}

/** The fields of these uses by table, each with those who get it. */
export function toTables(
  uses: Told<Use>[],
  origins: ReadonlyMap<string, OriginRow>,
  audienceOf: AudienceOf,
): AppPreviewTable[] {
  const fields = new Map<string, AppPreviewField & { tableId: string }>();
  const tables = new Map<string, string>();
  for (const { item, grantIds } of uses) {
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
}

export async function toEntries(
  client: PoolClient,
  baseId: string,
  windows: Told<Exposure["windows"][number] & { reason: EntriesReason }>[],
  document: AppDocument,
  audienceOf: AudienceOf,
): Promise<AppPreviewEntries[]> {
  const { rows: tableNames } = await client.query<{
    id: string;
    name: string;
  }>("SELECT id, name FROM base_table WHERE base_id = $1", [baseId]);
  const tableName = new Map(tableNames.map(({ id, name }) => [id, name]));
  return windows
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
}

/** What everybody newly reads without an account. */
export type AppPublicNews = {
  /** The pages that everybody opens now and could not before. */
  pages: { id: string; name: string }[];
  /** The forms that everybody sends now and could not before. title is null for one without. */
  forms: { pageId: string; blockId: string; title: string | null }[];
  /** For everybody, like the entries. */
  visible: AppPreviewTable[];
  /** Where more entries are read than before. */
  entries: AppPreviewEntries[];
};
export const NO_PUBLIC_NEWS: AppPublicNews = {
  pages: [],
  forms: [],
  visible: [],
  entries: [],
};

/** What the database leaves of the content for those without an account, see app.public_parts. */
async function toPublicContent(
  client: PoolClient,
  baseId: string,
  { app, views, names }: AppContent,
): Promise<AppContent> {
  const { rows } = await client.query<{
    left: { document: AppDocument } & Omit<AppContent, "app">;
  }>(
    "SELECT app.preview_public_parts($1, $2::jsonb, $3::jsonb, $4::jsonb) AS left",
    [baseId, ...[app, views, names].map((part) => JSON.stringify(part))],
  );
  const { document, ...left } = rows[0]!.left;
  return { app: document, ...left };
}

/** `before` is what everybody reads already, null while the app is not public. */
export async function tellPublicNews(
  client: PoolClient,
  baseId: string,
  appId: string,
  contents: { after: AppContent; before: AppContent | null },
): Promise<AppPublicNews> {
  const { after, before, origins } = await loadCompared(client, baseId, appId, {
    after: await toPublicContent(client, baseId, contents.after),
    before:
      contents.before &&
      (await toPublicContent(client, baseId, contents.before)),
  });
  const exposed = (one: Publication | null): Exposure =>
    one
      ? expand(
          readsOf(one, () => true),
          origins,
          one.names,
        )
      : { windows: [], uses: [] };
  const added = addedBy(exposed(after), exposed(before));
  const news = tellAdded(() => added, [], new Set());
  const pagesOf = (one: Publication | null) =>
    one ? withoutGaps(showApp(one), one.gaps).app.pages : [];
  const known = new Set(pagesOf(before).map(({ id }) => id));
  const formsOf = (one: Publication | null) =>
    pagesOf(one).flatMap((page) =>
      page.blocks.flatMap((block) =>
        block.type === "form"
          ? { pageId: page.id, blockId: block.id, title: block.title ?? null }
          : [],
      ),
    );
  const sent = new Set(formsOf(before).map(({ blockId }) => blockId));
  const forAll: AudienceOf = () => "all";
  return {
    pages: pagesOf(after)
      .filter(({ id }) => !known.has(id))
      .map(({ id, name }) => ({ id, name })),
    forms: formsOf(after).filter(({ blockId }) => !sent.has(blockId)),
    visible: toTables(news.visible, origins, forAll),
    entries: await toEntries(client, baseId, news.windows, after.app, forAll),
  };
}
