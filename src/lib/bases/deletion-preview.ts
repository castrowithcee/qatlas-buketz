import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { clientHasPlacePermission } from "@/lib/permissions";
import { restorableUntil } from "@/lib/tasks/sql";
import { namesEntries, selectBaseField } from "./fields";
import {
  DEPENDENT_COLUMNS,
  DEPENDENT_TABLES,
  type DependentField,
} from "./formula-store";
import { MAX_WRITTEN_ENTRIES } from "./rules";
import { changingBase, UUID, type Refused } from "./shared";
import { selectShownOn, type ShownOn } from "./shown-on";
import { getTableIn } from "./tables";
import { selectOtherSide, type SideRefusal } from "./trash";

/** What deleting a table, a field or entries changes elsewhere. Changes nothing itself. */

export type BaseDeletionPreview = {
  status: "ok";
  /** If it were deleted now. Null while nothing ends the trash. */
  restorableUntil: string | null;
  /** The entries that go, or that have a value or a link in the field. */
  entryCount: number;
  /** The links between entries that are gone then. */
  linkCount: number;
  /** The comments on the entries that go. Files that these name stay. */
  commentCount: number;
  /** The field of the other side, which goes along with a link field. */
  otherSide: DependentField | null;
  /** Link fields that stay and lose these links, as far as the actor sees them. */
  linkFields: DependentField[];
  hiddenLinkFields: number;
  /**
   * Formulas and lookups that read what goes, also over others. Without a table or a field they are not
   * available, without an entry they result in something else.
   */
  dependents: (DependentField & { type: "formula" | "lookup" })[];
  hiddenDependents: number;
  /** Saved views that go with the table or name the field. Hidden ones are also the personal ones of others. */
  views: {
    id: string;
    name: string;
    tableId: string;
    shared: boolean;
  }[];
  hiddenViews: number;
  /** Apps of bases that the actor manages, which name what goes and no longer show it. */
  appCount: number;
  /** Rules that rest with the table, or that name the field or a formula that reads it. */
  ruleCount: number;
  /** Only of a table. */
  shownOn: ShownOn | null;
};
export type PreviewBaseDeletionResult =
  | BaseDeletionPreview
  | { status: "name_field" | "no_entry" }
  | SideRefusal
  | Refused;

/** What app.base_deletion_effect finds, with the ids of what the actor may not see. */
type Effect = {
  entries: number;
  links: number;
  comments: number;
  fields: string[];
  readers: string[];
  going: string[];
  views: string[];
  apps: number;
  rules: number;
};

/** What a change of the table is refused with, apart from the version. The same order as in lockBase. */
export async function refuse(
  client: PoolClient,
  baseId: string,
  tableId: string,
  permission: "project.edit" | "project.manage",
): Promise<Refused | null> {
  const may = (
    permission: "project.view" | "project.edit" | "project.manage",
  ) => clientHasPlacePermission(client, "base", baseId, permission);
  if (!(await may("project.view"))) return { status: "not_found" };
  if (!(await may(permission))) return { status: "forbidden" };
  const { rows } = await client.query<{ archived: boolean }>(
    "SELECT archived_at IS NOT NULL AS archived FROM base WHERE id = $1",
    [baseId],
  );
  if (rows[0]!.archived) return { status: "archived" };
  await client.query("SELECT app.check_base_writable($1)", [baseId]);
  return (await getTableIn(client, baseId, tableId))
    ? null
    : { status: "not_found" };
}

export function previewBaseTableDeletion(
  actor: Actor,
  baseId: string,
  tableId: string,
): Promise<PreviewBaseDeletionResult> {
  return changingBase<PreviewBaseDeletionResult>(
    actor,
    async (client) =>
      (await refuse(client, baseId, tableId, "project.manage")) ?? {
        ...(await preview(client, tableId, null, null)),
        shownOn: await selectShownOn(client, baseId, tableId),
      },
  );
}

export function previewBaseFieldDeletion(
  actor: Actor,
  baseId: string,
  tableId: string,
  fieldId: string,
): Promise<PreviewBaseDeletionResult> {
  return changingBase<PreviewBaseDeletionResult>(actor, async (client) => {
    const refused = await refuse(client, baseId, tableId, "project.manage");
    if (refused) return refused;
    const field = await selectBaseField(client, tableId, fieldId);
    if (!field) return { status: "not_found" };
    const other = await selectOtherSide(client, field.id);
    if (other && !other.manages) return { status: "other_forbidden" };
    if (other && !other.open) return { status: "other_archived" };
    if (other) {
      await client.query("SELECT app.check_base_writable($1)", [other.baseId]);
    }
    if (await namesEntries(client, field)) return { status: "name_field" };
    return preview(client, tableId, field.id, null);
  });
}

/** Of at most MAX_WRITTEN_ENTRIES. Those that are not in the table do not count. */
export function previewBaseEntriesDeletion(
  actor: Actor,
  baseId: string,
  tableId: string,
  entryIds: string[],
): Promise<PreviewBaseDeletionResult> {
  if (entryIds.length > MAX_WRITTEN_ENTRIES) {
    throw new Error("Too many entries for one call");
  }
  const ids = entryIds.filter((id) => UUID.test(id));
  return changingBase<PreviewBaseDeletionResult>(actor, async (client) => {
    const refused = await refuse(client, baseId, tableId, "project.edit");
    if (refused) return refused;
    const found = await preview(client, tableId, null, ids);
    return found.entryCount === 0 ? { status: "no_entry" } : found;
  });
}

async function preview(
  client: PoolClient,
  tableId: string,
  fieldId: string | null,
  entryIds: string[] | null,
): Promise<BaseDeletionPreview> {
  const { rows } = await client.query<{ effect: Effect; until: string | null }>(
    `SELECT app.base_deletion_effect(t.id, $2, $3::uuid[]) AS effect,
            ${restorableUntil("t.workspace_id", "now()")} AS until
       FROM base_table t WHERE t.id = $1`,
    [tableId, fieldId, entryIds],
  );
  const { effect, until } = rows[0]!;
  const { rows: seen } = await client.query<
    DependentField & { type: "formula" | "lookup" }
  >(
    `SELECT ${DEPENDENT_COLUMNS}, f.type FROM ${DEPENDENT_TABLES}
      WHERE f.id = ANY ($1::uuid[]) ORDER BY lower(b.name), lower(t.name), f.position, f.id`,
    [[...effect.fields, ...effect.readers, ...effect.going]],
  );
  const { rows: views } = await client.query<
    BaseDeletionPreview["views"][number]
  >(
    `SELECT id, name, table_id AS "tableId", shared FROM base_view
      WHERE id = ANY ($1::uuid[]) ORDER BY position, id`,
    [effect.views],
  );
  const among = (ids: string[]) => {
    const all = new Set(ids);
    return seen.filter(({ id }) => all.has(id));
  };
  const plain = (field: DependentField): DependentField => ({
    id: field.id,
    name: field.name,
    tableId: field.tableId,
    tableName: field.tableName,
    baseId: field.baseId,
    baseName: field.baseName,
  });
  const linkFields = among(effect.fields).map(plain);
  const dependents = among(effect.readers);
  const other =
    fieldId === null
      ? undefined
      : among(effect.going).find(({ id }) => id !== fieldId);
  return {
    status: "ok",
    restorableUntil: until,
    entryCount: effect.entries,
    linkCount: effect.links,
    commentCount: effect.comments,
    otherSide: other ? plain(other) : null,
    linkFields,
    hiddenLinkFields: effect.fields.length - linkFields.length,
    dependents,
    hiddenDependents: effect.readers.length - dependents.length,
    views,
    hiddenViews: effect.views.length - views.length,
    appCount: effect.apps,
    ruleCount: effect.rules,
    shownOn: null,
  };
}
