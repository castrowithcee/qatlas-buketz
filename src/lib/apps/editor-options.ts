import type { Actor } from "@/lib/auth/actor";
import {
  getBaseEntry,
  listBaseEntries,
  listBaseFieldOptions,
  listBaseFields,
  listBaseTables,
  listBaseViews,
  nameBasePeople,
  type BaseField,
  type BaseFieldCursor,
  type BaseFieldOption,
  type BaseFieldOptionCursor,
  type BasePerson,
  type BaseTableCursor,
  type BaseViewCursor,
} from "@/lib/bases";
import { resultAs, type EntryField } from "@/lib/bases/entry";
import type { BaseViewPresentation } from "@/lib/bases/rules";
import { UUID } from "@/lib/bases/shared";
import { withActingAccount } from "@/lib/db";
import { entryField } from "@/lib/bases/view-options";
import { hasOptions, type BaseFieldType } from "@/lib/fields/value";
import { withFormat } from "@/lib/formulas/types";
import { listAppGrants, type AppGrant, type AppGrantCursor } from "./access";
import { isChangeable } from "./format";
import { spellOut } from "./format/published";
import { reachOf } from "./read";

/** What the editor offers to set up a draft with, for those who manage the base, with a session. */

export type AppEditorOptions = {
  baseId: string;
  tables: {
    id: string;
    name: string;
    fields: {
      id: string;
      name: string;
      type: BaseFieldType;
      /** Whether an app can let it be changed at all. One that the draft uses in own is only read nevertheless. */
      editable: boolean;
      /** Whether a form can ask for it. */
      asked: boolean;
      /** Whether a form can write a fixed value into it, of a date also the day it is sent. */
      preset: boolean;
      /** Whether every entry has to fill it and nothing else does: a form without it cannot be sent. */
      demanded: boolean;
      /** Of a link to entries the table it leads to. sameBase allows it as the way to the own entries. */
      link: { tableId: string; sameBase: boolean } | null;
      /** As a filter compares it, see EntryField. */
      lookup: EntryField["lookup"];
      result: EntryField["result"];
      /** Of a lookup or a formula what its values are shown as, null when that is hidden or not the case. */
      reads: BaseFieldType | null;
      /** To choose from, for a lookup those of the field it reads. Never values of entries. */
      options: Pick<
        BaseFieldOption,
        "id" | "name" | "color" | "icon" | "active"
      >[];
    }[];
    /** The shared ones alone, others cannot be shown. */
    views: {
      id: string;
      name: string;
      presentation: BaseViewPresentation;
      /** A chart that is but one number. */
      isNumber: boolean;
      /** The fields that it shows. */
      shows: string[];
    }[];
  }[];
  /** What a block of type button can start. */
  rules: {
    id: string;
    /** Of the button in the table. */
    label: string;
    tableId: string;
    fieldId: string;
    /** Whether pressing it does something now. */
    usable: boolean;
  }[];
  /** Of each table with such a rule the first one, and those that buttons of the draft name, as far as they are there. */
  entries: { id: string; tableId: string; name: string | null }[];
  /** Whom filters of the draft name, as far as they see the base. All others are searched. */
  people: BasePerson[];
  /** What visibleTo can name. */
  grants: AppGrant[];
};

/** What a form can do with a field of a table of the base. */
export function formTraits(field: BaseField, baseId: string) {
  const { type, link, required, defaultValue } = field;
  const canAsk = isChangeable({ type });
  return {
    asked: canAsk || link?.target?.baseId === baseId,
    preset: canAsk && type !== "person",
    demanded: required && defaultValue === null,
  };
}

export async function all<T, C>(
  page: (after: C | null) => Promise<{ items: T[]; next: C | null } | null>,
): Promise<T[]> {
  const items: T[] = [];
  let after: C | null = null;
  do {
    const found: { items: T[]; next: C | null } | null = await page(after);
    if (!found) break;
    items.push(...found.items);
    after = found.next;
  } while (after);
  return items;
}

/** What a filter needs to offer values of the field. */
async function valuesOf(actor: Actor, baseId: string, field: BaseField) {
  const { lookup, formula } = field;
  const target = lookup?.target;
  const source =
    field.type === "lookup"
      ? target && { ...target, type: target.type }
      : { baseId, tableId: field.tableId, fieldId: field.id, type: field.type };
  const result = withFormat(formula?.result ?? null, field.format);
  const item = result?.kind === "list" ? result.of : result;
  const options =
    source?.type && hasOptions(source.type)
      ? await all(async (after: BaseFieldOptionCursor | null) =>
          listBaseFieldOptions(
            actor,
            source.baseId,
            source.tableId,
            source.fieldId,
            { limit: 200, after },
          ),
        )
      : [];
  const reads: BaseFieldType | null =
    field.type === "lookup"
      ? lookup?.aggregation === "count"
        ? "number"
        : (source?.type ?? null)
      : item
        ? resultAs(item).type
        : null;
  return {
    reads,
    options: options.map(({ id, name, color, icon, active }) => ({
      ...{ id, name, color, icon, active },
    })),
  };
}

const listButtonRules = (
  actor: Actor,
  baseId: string,
): Promise<AppEditorOptions["rules"]> =>
  withActingAccount(actor, async (client) => {
    const { rows } = await client.query<AppEditorOptions["rules"][number]>(
      `SELECT r.id, b.label, f.table_id AS "tableId", f.id AS "fieldId", app.is_base_button_usable(f.id) AS usable
         FROM automation r
         JOIN base_field f ON f.id::text = r.trigger_field AND f.table_id = r.table_id AND f.type = 'button'
         JOIN base_button b ON b.field_id = f.id
        WHERE r.place_id = $1 AND r.trigger_type = 'entry.button_pressed'
        ORDER BY f.table_id, f.position, f.id`,
      [baseId],
    );
    return rows;
  });

/** The texts that filters of the draft compare with. Those of fields for a person are ids of accounts. */
const listFilterPeople = (actor: Actor, appId: string): Promise<string[]> =>
  withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ value: string }>(
      `SELECT DISTINCT n.value #>> '{}' AS value
         FROM base_app_draft d
        CROSS JOIN LATERAL jsonb_path_query(
          d.document, '$.pages[*].blocks[*].filter.**.values[*] ? (@.type() == "string")') n (value)
        WHERE d.id = $1`,
      [appId],
    );
    return rows.map(({ value }) => value);
  });

async function listPressedEntries(
  actor: Actor,
  baseId: string,
  appId: string,
  tableIds: string[],
): Promise<AppEditorOptions["entries"]> {
  const named = await withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ id: string; tableId: string }>(
      `SELECT e.id, e.table_id AS "tableId"
         FROM base_app_draft d
        CROSS JOIN LATERAL jsonb_path_query(d.document, '$.pages[*].blocks[*] ? (@.type == "button").entryId') n (id)
         JOIN base_entry e ON e.id = (n.id #>> '{}')::uuid AND e.base_id = $2
        WHERE d.id = $1`,
      [appId, baseId],
    );
    return new Map(rows.map(({ id, tableId }) => [id, tableId]));
  });
  const all = await Promise.all([
    ...tableIds.map(async (tableId) => {
      const query = { limit: 1, after: null, fieldIds: [] };
      const found = await listBaseEntries(actor, baseId, tableId, query);
      return found.status === "ok" ? found.items[0] : undefined;
    }),
    ...[...named].map(([id, tableId]) =>
      getBaseEntry(actor, baseId, tableId, id),
    ),
  ]);
  return [
    ...new Map(
      all.flatMap((entry) => {
        if (!entry) return [];
        const { id, tableId, name } = entry;
        return [[id, { id, tableId, name }] as const];
      }),
    ).values(),
  ];
}

/** Null when the app is not there for the actor in this workspace. */
export async function getAppEditorOptions(
  actor: Actor,
  workspaceId: string,
  appId: string,
): Promise<AppEditorOptions | null> {
  if (actor.tokenId || !UUID.test(workspaceId) || !UUID.test(appId)) {
    return null;
  }
  const baseId = await withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ baseId: string }>(
      `SELECT base_id AS "baseId" FROM base_app
        WHERE id = $1 AND workspace_id = $2 AND deleted_at IS NULL`,
      [appId, workspaceId],
    );
    const found = rows[0]?.baseId;
    return found && (await reachOf(client, found)) === "manages" ? found : null;
  });
  if (!baseId) return null;
  const tables = await all((after: BaseTableCursor | null) =>
    listBaseTables(actor, baseId, { limit: 200, after }),
  );
  const rules = await listButtonRules(actor, baseId);
  return {
    baseId,
    tables: await Promise.all(
      tables.map(async ({ id, name }) => {
        const fields = await all((after: BaseFieldCursor | null) =>
          listBaseFields(actor, baseId, id, { limit: 200, after }),
        );
        const views = await all((after: BaseViewCursor | null) =>
          listBaseViews(actor, baseId, id, { limit: 200, after }),
        );
        const compared = fields.map(entryField);
        return {
          id,
          name,
          fields: await Promise.all(
            fields.map(async (field, at) => {
              const { id, name, type, link } = field;
              const { lookup, result } = compared[at]!;
              return {
                ...{ id, name, type, lookup, result },
                ...(await valuesOf(actor, baseId, field)),
                editable: isChangeable({ type }),
                ...formTraits(field, baseId),
                link: link?.target
                  ? {
                      tableId: link.target.tableId,
                      sameBase: link.target.baseId === baseId,
                    }
                  : null,
              };
            }),
          ),
          views: views
            .filter(({ shared }) => shared)
            .map(({ id: viewId, name, presentation, options }) => ({
              id: viewId,
              name,
              presentation,
              shows:
                spellOut({ tableId: id, name, presentation, options }, compared)
                  .fields ?? [],
              isNumber:
                presentation === "chart" && options.chart?.kind === "number",
            })),
        };
      }),
    ),
    rules,
    entries: await listPressedEntries(actor, baseId, appId, [
      ...new Set(rules.map(({ tableId }) => tableId)),
    ]),
    people: await nameBasePeople(
      actor,
      baseId,
      [],
      await listFilterPeople(actor, appId),
    ),
    grants: await all(async (after: AppGrantCursor | null) => {
      const found = await listAppGrants(actor, baseId, appId, {
        limit: 200,
        after,
      });
      return found.status === "ok" ? found : null;
    }),
  };
}
