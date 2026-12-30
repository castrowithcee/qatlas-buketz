import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { clientHasPlacePermission } from "@/lib/permissions";
import { recordBaseViewChange } from "@/lib/sync";
import { normalizeViewName } from "@/lib/views/rules";
import { loadOptionIds, loadShape } from "./entry";
import { filterConditions } from "./entry-filter";
import { seesTable } from "./fields";
import type { BaseViewPresentation } from "./rules";
import { changingBase, UUID, type Protected } from "./shared";
import {
  baseViewOptionsSchema,
  namedPeople,
  resolveBaseViewOptions,
  type BaseViewOptions,
  type BaseViewSource,
  type IgnoredBasePart,
} from "./view-options";

/**
 * Saved views of the entries of a table, with the rules of those of a project (src/lib/views): a
 * personal one exists only for the account that created it, a shared one for everybody who sees the
 * base. Creating needs project.view, sharing also project.edit; a shared view is changed by its
 * author and by whoever holds project.manage. A view the actor does not see answers like one that
 * does not exist.
 */

export type BaseView = {
  id: string;
  baseId: string;
  tableId: string;
  name: string;
  shared: boolean;
  /** Created by the actor. */
  own: boolean;
  /** The actor may rename, change, order and delete it and take back its sharing. */
  canChange: boolean;
  presentation: BaseViewPresentation;
  options: BaseViewOptions;
  version: number;
};
type Row = BaseView & {
  createdBy: string | null;
  authorExists: boolean;
  position: string;
};

/** $1 is the table, $2 the acting account. */
const SELECT = `SELECT id, base_id AS "baseId", table_id AS "tableId", created_by AS "createdBy",
       name, shared, presentation, options, version, position::text AS position,
       EXISTS (SELECT 1 FROM auth_user u
                WHERE u.id = created_by AND u.deleted_at IS NULL) AS "authorExists",
       COALESCE(created_by = $2, false) AS own,
       COALESCE(created_by = $2, false)
         OR (shared AND app.has_place_permission(base_id, 'project.manage')) AS "canChange"
  FROM base_view WHERE table_id = $1`;

const toView = (row: Row): BaseView => ({
  id: row.id,
  baseId: row.baseId,
  tableId: row.tableId,
  name: row.name,
  shared: row.shared,
  own: row.own,
  canChange: row.canChange,
  presentation: row.presentation,
  options: row.options,
  version: row.version,
});

async function selectView(
  client: PoolClient,
  actor: Actor,
  baseId: string,
  tableId: string,
  viewId: string,
): Promise<Row | null> {
  if (![baseId, tableId, viewId].every((id) => UUID.test(id))) return null;
  const { rows } = await client.query<Row>(
    `${SELECT} AND id = $3 AND base_id = $4`,
    [tableId, actor.accountId, viewId, baseId],
  );
  return rows[0] ?? null;
}

export type BaseViewCursor = { position: string; id: string };
export type BaseViewPage = {
  items: BaseView[];
  /** Where the next page starts; null on the last page. */
  next: BaseViewCursor | null;
};

/** The views the actor sees, in their order; null when it does not see the table. */
export function listBaseViews(
  actor: Actor,
  baseId: string,
  tableId: string,
  input: { limit: number; after: BaseViewCursor | null },
): Promise<BaseViewPage | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await seesTable(client, baseId, tableId))) return null;
    // One extra row tells whether another page follows.
    const { rows } = await client.query<Row>(
      `${SELECT} AND ($3::numeric IS NULL OR (position, id) > ($3::numeric, $4::uuid))
        ORDER BY base_view.position, id LIMIT $5`,
      [
        tableId,
        actor.accountId,
        input.after?.position ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map(toView),
      next:
        last && rows.length > input.limit
          ? { position: last.position, id: last.id }
          : null,
    };
  });
}

export function getBaseView(
  actor: Actor,
  baseId: string,
  tableId: string,
  viewId: string,
): Promise<BaseView | null> {
  return withActingAccount(actor, async (client) => {
    const row = await selectView(client, actor, baseId, tableId, viewId);
    return row && toView(row);
  });
}

/** What the table offers the actor of the things the options name. The caller has checked the table. */
export async function loadViewSource(
  client: PoolClient,
  baseId: string,
  tableId: string,
  all: BaseViewOptions[],
): Promise<BaseViewSource> {
  const { fields } = await loadShape(client, tableId);
  const people = all.flatMap(({ filter }) => namedPeople(filter, fields));
  // Entries still name accounts that lost the base, so these can still be asked for.
  const { rows: gone } =
    people.length > 0
      ? await client.query<{ key: string }>(
          `WITH seeing AS MATERIALIZED (SELECT app.accounts_with_permission($1, 'project.view') AS id)
           SELECT DISTINCT p.field_id || ':' || p.account_id AS key
             FROM unnest($3::text[], $4::text[]) p(field_id, account_id)
            WHERE p.account_id NOT IN (SELECT id::text FROM seeing)
              AND NOT EXISTS (SELECT 1 FROM app.base_entry_page($2, jsonb_build_object(
                    'limit', 1, 'fields', '[]'::jsonb, 'filter', jsonb_build_array(jsonb_build_object(
                      'field', p.field_id, 'op', 'eq', 'values', jsonb_build_array(p.account_id))))))`,
          [
            baseId,
            tableId,
            people.map(({ fieldId }) => fieldId),
            people.map(({ accountId }) => accountId),
          ],
        )
      : { rows: [] };
  return {
    fields,
    optionIds: await loadOptionIds(
      client,
      fields,
      all.flatMap(({ filter }) =>
        filterConditions(filter).map(({ fieldId }) => fieldId),
      ),
    ),
    gone: new Set(gone.map(({ key }) => key)),
  };
}

export type ResolvedBaseOptions = {
  options: BaseViewOptions;
  ignored: IgnoredBasePart[];
};

/**
 * The options as they apply for the actor now: what the table no longer has is left out and named.
 * Null when the actor does not see the table.
 */
export async function resolveBaseOptions(
  actor: Actor,
  baseId: string,
  tableId: string,
  options: BaseViewOptions,
  presentation?: BaseViewPresentation,
): Promise<ResolvedBaseOptions | null> {
  const all = await resolveAllBaseOptions(actor, baseId, tableId, [
    { options, presentation },
  ]);
  return all && all[0]!;
}

/** The same for several at once, such as all views of the table. */
export function resolveAllBaseOptions(
  actor: Actor,
  baseId: string,
  tableId: string,
  all: (Pick<BaseView, "options"> & Partial<Pick<BaseView, "presentation">>)[],
): Promise<ResolvedBaseOptions[] | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await seesTable(client, baseId, tableId))) return null;
    const source = await loadViewSource(
      client,
      baseId,
      tableId,
      all.map(({ options }) => options),
    );
    return all.map(({ options, presentation }) =>
      resolveBaseViewOptions(options, source, presentation),
    );
  });
}

/** The view as it opens for the actor. */
export async function resolveBaseView(
  actor: Actor,
  baseId: string,
  tableId: string,
  viewId: string,
): Promise<({ view: BaseView } & ResolvedBaseOptions) | null> {
  const view = await getBaseView(actor, baseId, tableId, viewId);
  const resolved =
    view &&
    (await resolveBaseOptions(
      actor,
      baseId,
      tableId,
      view.options,
      view.presentation,
    ));
  return resolved && { view, ...resolved };
}

export type InvalidBaseViewOptions = {
  status: "invalid_options";
  /** The parts the table does not offer, none when the shape is wrong. */
  ignored: IgnoredBasePart[];
};

/** New options are taken only when the table offers all of them. */
export async function checkViewOptions(
  actor: Actor,
  baseId: string,
  tableId: string,
  input: unknown,
  presentation: BaseViewPresentation,
): Promise<
  | { status: "ok"; options: BaseViewOptions }
  | InvalidBaseViewOptions
  | { status: "not_found" }
> {
  const parsed = baseViewOptionsSchema.safeParse(input);
  const resolved = await resolveBaseOptions(
    actor,
    baseId,
    tableId,
    parsed.success ? parsed.data : baseViewOptionsSchema.parse({}),
    parsed.success ? presentation : undefined,
  );
  if (!resolved) return { status: "not_found" };
  return !parsed.success || resolved.ignored.length > 0
    ? { status: "invalid_options", ignored: resolved.ignored }
    : { status: "ok", options: resolved.options };
}

/** The options of a view after a change of them or of how it is shown. */
export async function checkViewChange(
  actor: Actor,
  view: Pick<BaseView, "baseId" | "tableId" | "presentation" | "options">,
  change: { presentation?: BaseViewPresentation; options?: unknown },
): ReturnType<typeof checkViewOptions> {
  const { baseId, tableId, options } = view;
  const presentation = change.presentation ?? view.presentation;
  if (change.options !== undefined) {
    return checkViewOptions(
      actor,
      baseId,
      tableId,
      change.options,
      presentation,
    );
  }
  if (presentation === "board" && view.presentation !== "board") {
    const resolved = await resolveBaseOptions(
      actor,
      baseId,
      tableId,
      options,
      presentation,
    );
    if (!resolved) return { status: "not_found" };
    // Whatever else the view has lost may stay as it is.
    const ignored = resolved.ignored.filter(({ key }) => key === "group");
    if (!resolved.options.group) return { status: "invalid_options", ignored };
  }
  return { status: "ok", options };
}

/** Serializes whatever changes the order of the views of a table. */
const lockViewOrder = (client: PoolClient, tableId: string) =>
  client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `base_view_order:${tableId.toLowerCase()}`,
  ]);

const record = (
  client: PoolClient,
  row: Pick<Row, "id" | "baseId" | "createdBy">,
  shared: boolean,
  version: number,
  kind: "upsert" | "delete" = "upsert",
) =>
  recordBaseViewChange(client, {
    baseId: row.baseId,
    viewId: row.id,
    kind,
    version,
    onlyFor: shared ? null : row.createdBy,
  });

/** A personal one. The caller holds the order of the views. */
async function insertView(
  client: PoolClient,
  actor: Actor,
  tableId: string,
  {
    name,
    presentation,
    options,
  }: Pick<BaseView, "name" | "presentation" | "options">,
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO base_view
       (id, workspace_id, base_id, table_id, created_by, name, presentation, options, position)
     SELECT $1::uuid, t.workspace_id, t.base_id, t.id, $3::uuid, $4::text, $5::text, $6::jsonb,
            COALESCE((SELECT max(v.position) FROM base_view v WHERE v.table_id = t.id), 0) + 1
       FROM base_table t WHERE t.id = $2`,
    [id, tableId, actor.accountId, name, presentation, JSON.stringify(options)],
  );
  return id;
}

export type CreateBaseViewResult =
  | { status: "created"; view: BaseView }
  | { status: "invalid_name" | "not_found" }
  | InvalidBaseViewOptions;

/** Adds a personal view behind all others. */
export async function createBaseView(
  actor: Actor,
  baseId: string,
  tableId: string,
  input: { name: string; presentation: BaseViewPresentation; options: unknown },
): Promise<CreateBaseViewResult> {
  const checked = await checkViewOptions(
    actor,
    baseId,
    tableId,
    input.options,
    input.presentation,
  );
  if (checked.status === "not_found") return checked;
  const name = normalizeViewName(input.name);
  if (name === null) return { status: "invalid_name" };
  if (checked.status !== "ok") return checked;
  return withActingAccount<CreateBaseViewResult>(actor, async (client) => {
    if (!(await seesTable(client, baseId, tableId))) {
      return { status: "not_found" };
    }
    await lockViewOrder(client, tableId);
    const id = await insertView(client, actor, tableId, {
      name,
      presentation: input.presentation,
      options: checked.options,
    });
    const row = await selectView(client, actor, baseId, tableId, id);
    // The table was deleted meanwhile.
    if (!row) return { status: "not_found" };
    await record(client, row, false, row.version);
    return { status: "created", view: toView(row) };
  });
}

/**
 * Adds a shared view behind all others and returns its id. The caller holds the base, within changingBase, and has
 * checked the table, the options and that the actor may share.
 */
export async function insertSharedBaseView(
  client: PoolClient,
  actor: Actor,
  { baseId, tableId }: { baseId: string; tableId: string },
  view: Pick<BaseView, "name" | "presentation" | "options">,
): Promise<string> {
  await lockViewOrder(client, tableId);
  const id = await insertView(client, actor, tableId, view);
  // Only a view that is there can be shared.
  await client.query("UPDATE base_view SET shared = true WHERE id = $1", [id]);
  const row = (await selectView(client, actor, baseId, tableId, id))!;
  await record(client, row, true, row.version);
  return id;
}

/**
 * The ids of shared views that show just this, in the order given. One that the table has already is taken, the others
 * are added behind all views. Null when the actor may not share any. The caller holds the base, within changingBase, and has
 * checked the table and the options.
 */
export async function haveSharedViews(
  client: PoolClient,
  actor: Actor,
  { baseId, tableId }: { baseId: string; tableId: string },
  views: Pick<BaseView, "name" | "presentation" | "options">[],
): Promise<string[] | null> {
  await lockViewOrder(client, tableId);
  const ids: string[] = [];
  for (const { name, presentation, options } of views) {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM base_view WHERE table_id = $1 AND shared AND presentation = $2 AND options = $3::jsonb
        ORDER BY position, id LIMIT 1`,
      [tableId, presentation, JSON.stringify(options)],
    );
    if (rows[0]) {
      ids.push(rows[0].id);
      continue;
    }
    if (
      !(await clientHasPlacePermission(client, "base", baseId, "project.edit"))
    ) {
      return null;
    }
    ids.push(
      await insertSharedBaseView(
        client,
        actor,
        { baseId, tableId },
        { name, presentation, options },
      ),
    );
  }
  return ids;
}

export type ChangeBaseViewResult =
  | { status: "changed"; view: BaseView }
  /** invalid_after: the view itself or none the actor sees at this table. */
  | { status: "invalid_name" | "invalid_after" | "not_found" | "forbidden" }
  /** Taking the sharing back would leave the view to nobody. */
  | { status: "author_gone" }
  /** Only of a shared view, or for sharing one. */
  | Protected
  | InvalidBaseViewOptions
  | VersionConflict;

/**
 * Renames a view, changes what it shows, moves it directly behind another one (null: to the front),
 * shares it or takes the sharing back. A foreign view that is no longer shared is personal to its
 * author again, and the actor does not see it any more.
 */
export async function changeBaseView(
  actor: Actor,
  baseId: string,
  tableId: string,
  viewId: string,
  change: {
    version: number;
    name?: string;
    presentation?: BaseViewPresentation;
    options?: unknown;
    after?: string | null;
    shared?: boolean;
  },
): Promise<ChangeBaseViewResult> {
  // Judged before the options, so that a hidden view answers like a missing one.
  const view = await getBaseView(actor, baseId, tableId, viewId);
  if (!view) return { status: "not_found" };
  const checked = await checkViewChange(actor, view, change);
  if (checked.status !== "ok") return checked;
  const name =
    change.name === undefined ? undefined : normalizeViewName(change.name);
  if (name === null) return { status: "invalid_name" };

  return changingBase<ChangeBaseViewResult>(actor, async (client) => {
    await lockViewOrder(client, tableId);
    const before = await selectView(client, actor, baseId, tableId, viewId);
    if (!before) return { status: "not_found" };
    if (!before.canChange) return { status: "forbidden" };
    const share = change.shared === true && !before.shared;
    if (
      share &&
      !(await clientHasPlacePermission(client, "base", baseId, "project.edit"))
    ) {
      return { status: "forbidden" };
    }
    const unshare = change.shared === false && before.shared;
    if (unshare && !before.authorExists) return { status: "author_gone" };
    const conflict = await lockVersion(
      client,
      "base_view",
      before.id,
      change.version,
    );
    if (conflict) return conflict;
    let position: string | null = before.position;
    if (change.after !== undefined) {
      position = await positionBehind(
        client,
        { table: "base_view", ownerColumn: "table_id", ownerId: tableId },
        before.id,
        change.after?.toLowerCase() ?? null,
      );
      if (position === null) return { status: "invalid_after" };
    }
    await client.query(
      `UPDATE base_view SET name = $2, presentation = $3, options = $4::jsonb,
              position = $5::numeric, shared = $6
        WHERE id = $1`,
      [
        before.id,
        name ?? before.name,
        change.presentation ?? before.presentation,
        JSON.stringify(
          change.options === undefined ? before.options : checked.options,
        ),
        position,
        before.shared || share,
      ],
    );
    let row = await selectView(client, actor, baseId, tableId, viewId);
    // The table was deleted meanwhile.
    if (!row) return { status: "not_found" };
    if (unshare) {
      const { rows } = await client.query<{ version: number }>(
        "SELECT app.unshare_base_view($1) AS version",
        [before.id],
      );
      const { version } = rows[0]!;
      // For everybody else the view is gone, without telling its version.
      await recordBaseViewChange(client, {
        baseId: row.baseId,
        viewId: row.id,
        kind: "delete",
        version: null,
        onlyFor: null,
      });
      row = { ...row, shared: false, canChange: row.own, version };
      await record(client, row, false, version);
    } else if (row.version !== before.version) {
      await record(client, row, row.shared, row.version);
    }
    return { status: "changed", view: toView(row) };
  });
}

export type RemoveBaseViewResult =
  | { status: "removed" }
  | { status: "not_found" | "forbidden" }
  /** Only of a shared view. */
  | Protected
  | VersionConflict;

export function removeBaseView(
  actor: Actor,
  baseId: string,
  tableId: string,
  viewId: string,
  version: number,
): Promise<RemoveBaseViewResult> {
  return changingBase<RemoveBaseViewResult>(actor, async (client) => {
    const row = await selectView(client, actor, baseId, tableId, viewId);
    if (!row) return { status: "not_found" };
    if (!row.canChange) return { status: "forbidden" };
    const conflict = await lockVersion(client, "base_view", row.id, version);
    if (conflict) return conflict;
    await client.query("DELETE FROM base_view WHERE id = $1", [row.id]);
    await record(client, row, row.shared, row.version, "delete");
    return { status: "removed" };
  });
}
