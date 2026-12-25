import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { loadShape } from "@/lib/bases/entry";
import { changingBase, lockBase, UUID, type Refused } from "@/lib/bases/shared";
import { haveSharedViews } from "@/lib/bases/views";
import { withActingAccount } from "@/lib/db";
import type { BaseFieldType } from "@/lib/fields/value";
import {
  EMPTY_APP,
  fillPage,
  isChangeable,
  lacksOf,
  readApp,
  templateLack,
  withViews,
  type AppPage,
  type AppTemplate,
  type OfferedTable,
  type TemplateLack,
  type TemplateTable,
} from "./format";
import { reachOf } from "./read";
import type { InvalidApp } from "./write";

/** Pages that are filled with the fields of a table, for those who manage the base. */

export type AppPageInput = {
  template: AppTemplate;
  name: string;
  /** Needed for every template but the empty one. */
  tableId?: string;
};
export type AppPageRefusal =
  | { status: "unknown_table" }
  | { status: "unfit_table"; lack: TemplateLack }
  /** The account may not share the views that the page needs. */
  | { status: "forbidden" }
  | Extract<InvalidApp, { status: "invalid_document" }>;

/** Null when the base has no such table. */
async function loadTable(
  client: PoolClient,
  baseId: string,
  tableId: string | undefined,
): Promise<TemplateTable | null> {
  if (!tableId || !UUID.test(tableId)) return null;
  const { rows } = await client.query<{
    id: string;
    name: string;
    isPercent: boolean;
    demanded: boolean;
    /** Whether it is a link to entries of the base. */
    leadsHere: boolean;
  }>(
    `SELECT f.id, f.name, f.number_format IS NOT DISTINCT FROM 'percent' AS "isPercent",
            f.required AND f.default_value IS NULL AS demanded,
            EXISTS (SELECT 1 FROM base_link l
                      JOIN base_table x ON x.id = CASE WHEN l.field_id = f.id THEN l.target_table_id ELSE l.table_id END
                     WHERE f.id IN (l.field_id, l.target_field_id) AND x.base_id = f.base_id) AS "leadsHere"
       FROM base_field f JOIN base_table t ON t.id = f.table_id WHERE t.id = $1 AND t.base_id = $2`,
    [tableId, baseId],
  );
  if (rows.length === 0) return null;
  const named = new Map(rows.map(({ id, ...field }) => [id, field]));
  const { fields } = await loadShape(client, tableId);
  return {
    id: tableId.toLowerCase(),
    fields: fields.flatMap((field) => {
      const more = named.get(field.id);
      if (!more) return [];
      const { leadsHere, ...rest } = more;
      return [{ ...field, ...rest, asked: isChangeable(field) || leadsHere }];
    }),
  };
}

/** The page with the views it needs, which the base has from then on. The caller holds the base, within changingBase. */
export async function buildPage(
  client: PoolClient,
  actor: Actor,
  baseId: string,
  { template, name, tableId }: AppPageInput,
): Promise<{ status: "ok"; page: AppPage } | AppPageRefusal> {
  const table =
    template === "empty" ? null : await loadTable(client, baseId, tableId);
  if (template !== "empty" && !table) return { status: "unknown_table" };
  const lack = table && templateLack(template, table.fields);
  if (lack) return { status: "unfit_table", lack };
  const { page, views } = fillPage(template, name, table);
  // Before anything is added to the base, for its name.
  const read = readApp({ ...EMPTY_APP, pages: [page] });
  if (!read.ok) return { status: "invalid_document", issues: read.issues };
  if (!table || views.length === 0) return { status: "ok", page };
  const ids = await haveSharedViews(
    client,
    actor,
    { baseId, tableId: table.id },
    views,
  );
  if (!ids) return { status: "forbidden" };
  const known = new Map(views.map(({ id }, at) => [id, ids[at]!]));
  return { status: "ok", page: withViews(page, known) };
}

export type CreateAppPageResult =
  { status: "created"; page: AppPage } | AppPageRefusal | Refused;

/** A page to put into the document of an app of the base. It is in none by that. */
export function createAppPage(
  actor: Actor,
  baseId: string,
  input: AppPageInput,
): Promise<CreateAppPageResult> {
  return changingBase<CreateAppPageResult>(actor, async (client) => {
    const base = await lockBase(client, baseId, "FOR SHARE");
    if (base.status !== "ok") return base;
    const built = await buildPage(client, actor, baseId, input);
    return built.status === "ok"
      ? { status: "created", page: built.page }
      : built;
  });
}

/** The tables of the base in their order, none for whoever does not manage it. */
export function listTemplateTables(
  actor: Actor,
  baseId: string,
): Promise<OfferedTable[]> {
  return withActingAccount(actor, async (client) => {
    if ((await reachOf(client, baseId)) !== "manages") return [];
    const { rows } = await client.query<{
      id: string;
      name: string;
      types: BaseFieldType[];
    }>(
      `SELECT t.id, t.name,
              ARRAY(SELECT f.type FROM base_field f WHERE f.table_id = t.id ORDER BY f.position, f.id) AS types
         FROM base_table t WHERE t.base_id = $1 ORDER BY t.position, t.id`,
      [baseId],
    );
    return rows.map(({ id, name, types }) => ({
      ...{ id, name },
      lacks: lacksOf(types.map((type) => ({ type }))),
    }));
  });
}
