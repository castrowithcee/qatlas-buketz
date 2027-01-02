import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { UUID, withFieldTrash } from "./definitions";
import type { FieldOption, NameCursor, Page } from "./index";
import { hasOptions, type FieldType, type FieldValue } from "./value";
import {
  checkNamedValues,
  checkProjectFieldValue,
  holdFieldTypes,
  sameValue,
  type CheckedFieldValues,
  type FieldValues,
  type InvalidFieldValue,
} from "./values";

/**
 * Values of custom fields at pages. A page can have those of its workspace and, in a project, the ones of that. What it
 * has besides, of an archived field or of a project it has left, stays and can be removed, but not set anew.
 */

type Client = Pick<PoolClient, "query">;

/**
 * Shows the queries in fn the fields that these pages have values of, also one of a project that the actor does not
 * see, as far as it sees the page. fn must not pass on the project of a field.
 */
export async function withPageFields<T>(
  client: Client,
  pageIds: string[],
  fn: () => Promise<T>,
): Promise<T> {
  const show = (ids: string[]) =>
    client.query("SELECT set_config('buketz.page_fields_of', $1, true)", [
      ids.length > 0 ? `{${ids.join(",")}}` : "",
    ]);
  await show(pageIds);
  const result = await fn();
  await show([]);
  return result;
}

/** For which page: a new one has no id yet. */
export type PageValuesAt = {
  workspaceId: string;
  placeId: string;
  pageId?: string;
};
type PlaceField = {
  id: string;
  type: FieldType;
  archived: boolean;
  /** Of a project that the page has left. */
  foreign: boolean;
};

/** Of a field `f`: whether the page $1 in the place $2 can get a new value of it, and whether it has one. */
const IS_OF_PLACE = "(f.project_id IS NULL OR f.project_id = $2::uuid)";
const IS_ON_PAGE = `EXISTS (SELECT 1 FROM field_value v
  WHERE v.page_id = $1::uuid AND v.definition_id = f.id)`;

/** Those of the fields that the page can have or has. Their types stay until the end of the transaction. */
async function selectFields(
  client: Client,
  { workspaceId, placeId, pageId }: PageValuesAt,
  ids: string[],
): Promise<PlaceField[]> {
  await holdFieldTypes(client, ids);
  const { rows } = await withPageFields(client, pageId ? [pageId] : [], () =>
    client.query<PlaceField>(
      `SELECT f.id, f.type, f.archived, NOT ${IS_OF_PLACE} AS "foreign"
         FROM field_definition f
        WHERE f.workspace_id = $3 AND f.id = ANY ($4::uuid[]) AND (${IS_OF_PLACE} OR ${IS_ON_PAGE})`,
      [pageId ?? null, placeId, workspaceId, ids.filter((id) => UUID.test(id))],
    ),
  );
  return rows;
}

/** Checks new values for a page without writing anything. current are the values it has. */
export async function checkPageValues(
  client: Client,
  at: PageValuesAt,
  values: Record<string, unknown> | undefined,
  current: FieldValues,
): Promise<InvalidFieldValue | { status: "ok"; changes: CheckedFieldValues }> {
  const ids = Object.keys(values ?? {});
  if (ids.length === 0) return { status: "ok", changes: [] };
  return checkNamedValues(
    client,
    { workspaceId: at.workspaceId, values, current },
    await selectFields(client, at, ids),
    "Not a field of the workspace or of the project this page lies in.",
    ({ archived, foreign }, value) => {
      if (value === null) return null;
      if (archived) return "The field is archived, its value can only go.";
      return foreign
        ? "The field belongs to a project this page has left, its value can only go."
        : null;
    },
  );
}

/**
 * What has to change so that the page has these values, those of an earlier version or of a page it is a copy of. A
 * value that cannot be chosen any more only stays where the page still has it, for all others the page keeps what it has.
 */
export async function bringPageValues(
  client: Client,
  at: PageValuesAt,
  wanted: FieldValues,
  current: FieldValues,
): Promise<CheckedFieldValues> {
  const ids = [...new Set([...Object.keys(wanted), ...Object.keys(current)])];
  const changed = ids.filter(
    (id) => !sameValue(wanted[id] ?? null, current[id] ?? null),
  );
  if (changed.length === 0) return [];
  const changes: CheckedFieldValues = [];
  for (const field of await selectFields(client, at, changed)) {
    const now = current[field.id] ?? null;
    let value: FieldValue = wanted[field.id] ?? null;
    if (value !== null) {
      if (field.archived || field.foreign) continue;
      if (field.type === "multi_select" && Array.isArray(value)) {
        value = await selectChoosable(client, field.id, value, now);
      }
      const checked = await checkProjectFieldValue(
        client,
        at.workspaceId,
        field,
        value,
        now,
      );
      if (!checked.ok || checked.value === null) continue;
      value = checked.value;
      if (sameValue(value, now)) continue;
    }
    changes.push({ field, value });
  }
  return changes;
}

/** Those of the options that are active or chosen already. */
async function selectChoosable(
  client: Client,
  fieldId: string,
  options: string[],
  now: FieldValue,
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM field_option WHERE definition_id = $1 AND active AND id = ANY ($2::uuid[])",
    [fieldId, options.filter((id) => UUID.test(id))],
  );
  const choosable = new Set([...rows.map(({ id }) => id), ...[now].flat()]);
  return options.filter((id) => choosable.has(id));
}

export type PageField = {
  id: string;
  name: string;
  description: string;
  type: FieldType;
  archived: boolean;
  /** Whether the page can get a new value of it. If not, it has one that can only stay or go. */
  selectable: boolean;
  /** Of the project the page lies in, not of the workspace. */
  own: boolean;
  /** In their order, inactive ones too. Null for a type without options. */
  options: FieldOption[] | null;
};

/**
 * The fields a page can get a value of, and those it has one of, by name. Null when the actor does not see the page.
 * Without a limit all of them. With ids instead those of them that the actor sees, whatever the page has now, for its
 * history with withDeleted also deleted ones, as archived.
 */
export function listPageFields(
  actor: Actor,
  pageId: string,
  input: {
    limit?: number;
    after?: NameCursor | null;
    ids?: string[];
    withDeleted?: boolean;
  } = {},
): Promise<Page<PageField, NameCursor> | null> {
  if (!UUID.test(pageId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const found = await client.query<{ placeId: string; workspaceId: string }>(
      `SELECT place_id AS "placeId", workspace_id AS "workspaceId" FROM page WHERE id = $1`,
      [pageId],
    );
    const page = found.rows[0];
    if (!page) return null;
    const { limit, after, ids, withDeleted } = input;
    const select = () =>
      withPageFields(client, [pageId], () =>
        client.query<{ json: PageField; sortKey: string }>(
          `SELECT lower(f.name) AS "sortKey", json_build_object(
                  'id', f.id, 'name', f.name, 'description', f.description, 'type', f.type,
                  'archived', f.archived OR f.deleted_at IS NOT NULL,
                  'selectable', ${IS_OF_PLACE} AND NOT f.archived AND f.deleted_at IS NULL,
                  'own', f.project_id IS NOT DISTINCT FROM $2::uuid,
                  'options', (SELECT COALESCE(json_agg(json_build_object(
                                       'id', o.id, 'name', o.name, 'color', o.color, 'icon', o.icon,
                                       'active', o.active, 'version', o.version)
                                     ORDER BY o.position, o.id), '[]'::json)
                                FROM field_option o WHERE o.definition_id = f.id)) AS json
           FROM field_definition f
          WHERE f.workspace_id = $3
            AND CASE WHEN $7::uuid[] IS NULL THEN ${IS_OF_PLACE} AND NOT f.archived OR ${IS_ON_PAGE}
                     ELSE f.id = ANY ($7) END
            AND ($4::text IS NULL OR (lower(f.name), f.id) > ($4::text, $5::uuid))
          ORDER BY lower(f.name), f.id
          LIMIT $6`,
          [
            pageId,
            page.placeId,
            page.workspaceId,
            after?.name ?? null,
            after?.id ?? null,
            limit === undefined ? null : limit + 1,
            ids?.filter((id) => UUID.test(id)) ?? null,
          ],
        ),
      );
    const { rows } = await (withDeleted
      ? withFieldTrash(client, select)
      : select());
    const items = limit === undefined ? rows : rows.slice(0, limit);
    const last = items.at(-1);
    return {
      items: items.map(({ json }) =>
        hasOptions(json.type) ? json : { ...json, options: null },
      ),
      next:
        last && rows.length > items.length
          ? { name: last.sortKey, id: last.json.id }
          : null,
    };
  });
}

/** The fields with values at these pages that nobody can choose anew once the pages lie in the target. */
export async function selectUnselectableFields(
  client: Client,
  pageIds: string[],
  targetId: string,
): Promise<{ id: string; name: string }[]> {
  const { rows } = await client.query<{ id: string; name: string }>(
    `SELECT f.id, f.name FROM field_definition f
      WHERE f.project_id <> $2 AND NOT f.archived
        AND EXISTS (SELECT 1 FROM field_value v JOIN page p ON p.id = v.page_id
                     WHERE v.definition_id = f.id AND p.id = ANY ($1::uuid[]) AND p.place_id = f.project_id)
      ORDER BY lower(f.name), f.id`,
    [pageIds, targetId],
  );
  return rows;
}

/** A value with the names of the options and of the person in the place of their ids. */
export type NamedFieldValue = {
  name: string;
  type: FieldType;
  value: FieldValue;
};

/** The values of these pages by the id of the page, ordered by the name of the field. A page without any is left out. */
export async function selectNamedValues(
  client: Client,
  pageIds: string[],
): Promise<Map<string, NamedFieldValue[]>> {
  const { rows } = await withPageFields(client, pageIds, () =>
    client.query<{ pageId: string; values: NamedFieldValue[] }>(
      `SELECT v.page_id AS "pageId", json_agg(json_build_object('name', f.name, 'type', f.type, 'value',
                CASE f.type
                  WHEN 'single_select' THEN (
                    SELECT to_json(o.name) FROM field_option o WHERE o.id = v.option_id)
                  WHEN 'multi_select' THEN (
                    SELECT json_agg(o.name ORDER BY o.position, o.id)
                      FROM field_option o WHERE o.definition_id = f.id AND o.id = ANY (v.option_ids))
                  WHEN 'person' THEN (SELECT to_json(u.name) FROM auth_user u WHERE u.id = v.account_id)
                  ELSE COALESCE(to_json(v.text_value), to_json(v.number_value), to_json(v.date_value),
                                to_json(v.boolean_value)) END)
                ORDER BY lower(f.name), f.id) AS values
         FROM field_value v JOIN field_definition f ON f.id = v.definition_id
        WHERE v.page_id = ANY ($1::uuid[])
        GROUP BY v.page_id`,
      [pageIds],
    ),
  );
  return new Map(rows.map(({ pageId, values }) => [pageId, values]));
}

/** The values of one page, empty when the actor does not see it. */
export const listNamedPageValues = (
  actor: Actor,
  pageId: string,
): Promise<NamedFieldValue[]> =>
  withActingAccount(
    actor,
    async (client) =>
      (await selectNamedValues(client, [pageId])).get(pageId) ?? [],
  );

/** A field that a page can get a new value of, with the options that can be chosen. */
export type SelectableField = Pick<PageField, "id" | "name" | "type"> & {
  options: { id: string; name: string }[];
};

/** Those of all pages in the place. */
export async function selectSelectableFields(
  client: Client,
  { workspaceId, placeId }: Pick<PageValuesAt, "workspaceId" | "placeId">,
): Promise<SelectableField[]> {
  const { rows } = await client.query<SelectableField>(
    `SELECT f.id, f.name, f.type,
            (SELECT COALESCE(json_agg(json_build_object('id', o.id, 'name', o.name) ORDER BY o.position, o.id), '[]'::json)
               FROM field_option o WHERE o.definition_id = f.id AND o.active) AS options
       FROM field_definition f
      WHERE f.workspace_id = $1 AND NOT f.archived AND ${IS_OF_PLACE}
      ORDER BY lower(f.name), f.id`,
    [workspaceId, placeId],
  );
  return rows;
}
