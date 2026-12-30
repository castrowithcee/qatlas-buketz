import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { isTimeZone } from "@/lib/accounts/time-zone";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import {
  addNewResponsibleGroup,
  checkResponsibleGroup,
  lockNewResponsibleGroup,
  lockResponsibleGroup,
  responsibleGroupSql,
  setResponsibleGroup,
  type NewResponsibleGroup,
  type NewResponsibleGroupRefusal,
  type ResponsibleGroup,
  type ResponsibleGroupRefusal,
} from "@/lib/groups";
import {
  clientHasPlacePermission,
  clientHasWorkspacePermission,
} from "@/lib/permissions";
import {
  addFirstManager,
  isLastManagerError,
  strongestRoleSql,
} from "@/lib/places";
import { recordChange } from "@/lib/sync";
import { outdateFormulas } from "./formula-store";
import {
  normalizeBaseDescription,
  normalizeBaseName,
  type BaseProtection,
} from "./rules";
import {
  changingBase,
  ENTRY_COUNT_SQL,
  PROTECTION,
  UUID,
  type Protected,
} from "./shared";

export * from "./comments";
export * from "./without-account-trash";
export {
  CONVERSION_EXAMPLES,
  convertBaseField,
  previewBaseConversion,
  type BaseConversionDenied,
  type BaseConversionPreview,
  type ConvertBaseFieldResult,
  type PreviewBaseConversionResult,
} from "./conversion";
export type { AffectedView } from "./conversion-views";
export {
  previewBaseEntriesDeletion,
  previewBaseFieldDeletion,
  previewBaseTableDeletion,
  type BaseDeletionPreview,
  type PreviewBaseDeletionResult,
} from "./deletion-preview";
export type { ShownOn } from "./shown-on";
export * from "./diagram";
export {
  changeBaseEntry,
  createBaseEntry,
  getBaseEntry,
  writeBaseEntries,
  type BaseEntryChange,
  type BaseEntryCreation,
  type WriteBaseEntryResult,
  type WrittenBaseEntry,
} from "./entries";
export * from "./export";
export { targetKey, type ExportTarget } from "./export-target";
export { duplicateBaseEntry } from "./entry-copy";
export { readEntryTargetTitles } from "./entry-descriptions";
export * from "./entry-files";
export type {
  BaseEntry,
  BaseEntryFile,
  BaseEntryFiles,
  BaseEntryLinks,
  BaseEntryLookup,
  BaseEntryValues,
} from "./entry";
export { chartGroup } from "./entry-filter";
export type {
  BaseCondition,
  BaseFilter,
  BaseFilterGroup,
  BaseGroupValue,
  GroupedValue,
} from "./entry-filter";
export type { BaseEntryFormula } from "./formula-results";
export * from "./entry-chart";
export {
  findBaseEntryOffset,
  listBaseEntries,
  readBaseEntries,
  summarizeBaseEntries,
  type BaseEntryCursor,
  type BaseEntryGroup,
  type BaseFieldSummary,
  type BaseSort,
  type ListBaseEntriesResult,
  type SummarizeBaseEntriesResult,
} from "./entry-query";
export * from "./entry-trash";
export * from "./examples";
export {
  changeBaseField,
  createBaseField,
  getBaseField,
  listBaseFields,
  listLackingBaseFields,
  type BaseField,
  type BaseFieldChange,
  type BaseFieldConversion,
  type BaseFieldCursor,
  type BaseFieldFormula,
  type BaseFieldLink,
  type BaseFieldLookup,
  type BaseFieldPage,
  type ChangeBaseFieldResult,
  type CreateBaseFieldResult,
  type NewBaseFieldLink,
  type NewBaseFieldLookup,
  type NumberFormat,
} from "./fields";
export type {
  DependentField,
  FormulaInUse,
  FormulaText,
  InvalidFormula,
} from "./formula-store";
export * from "./formulas";
export * from "./history";
export * from "./history-changes";
export * from "./history-choices";
export type {
  BaseHistoryActor,
  BaseHistoryField,
  BaseHistoryKind,
} from "./history-shared";
export * from "./history-undo";
export * from "./link-editing";
export * from "./link-choices";
export * from "./linking";
export * from "./members";
export { withOperationKey } from "./operation";
export * from "./options";
export * from "./handover";
export * from "./own";
export * from "./protection";
export * from "./rules";
export type { BaseEntryRef, Protected } from "./shared";
export * from "./page-base";
export * from "./page-buttons";
export * from "./page-views";
export * from "./views";
export * from "./tables";
export {
  countBaseTrash,
  deleteBaseField,
  deleteBaseTable,
  listBaseTrash,
  restoreBaseField,
  restoreBaseTable,
  type BaseTrashCounts,
  type BaseTrashCursor,
  type BaseTrashKind,
  type DeleteBaseFieldResult,
  type DeleteBaseTableResult,
  type ListBaseTrashResult,
  type RestoreBaseFieldResult,
  type RestoreBaseTableResult,
  type TrashedBaseObject,
  type UnavailableFields,
} from "./trash";

/**
 * Bases: places for structured data in tables. Who sees one is decided by row level security alone,
 * through the rights in the place, which count for all of its tables. No query here narrows that to
 * memberships.
 */

export type Base = {
  id: string;
  workspaceId: string;
  /** The personal area it lies in, null for a base of the team. */
  personalAreaId: string | null;
  name: string;
  /** Plain text, empty when there is none. */
  description: string;
  archived: boolean;
  /** Restricted: only those on its list change it, see protection.ts. */
  protection: BaseProtection;
  /** False while the protection keeps the actor from changing it. Says nothing of its rights. */
  isOpen: boolean;
  /** One of the groups with a role in it, whose leads manage it. */
  responsibleGroup: ResponsibleGroup | null;
  /** What times in its formulas read as, whoever looks at them. */
  timeZone: string;
  version: number;
  /** The strongest role the actor holds in it, own or through a group. Null for one who sees it without any. */
  roleName: string | null;
  /** In their order. */
  tables: { id: string; name: string; entryCount: number }[];
};

const COLUMNS = `b.id, b.workspace_id AS "workspaceId", b.name, b.description,
       (SELECT pl.area_id FROM place pl WHERE pl.id = b.id) AS "personalAreaId",
       b.archived_at IS NOT NULL AS archived, ${PROTECTION} AS protection,
       app.base_refusal(b.id) IS NULL AS "isOpen", b.time_zone AS "timeZone", b.version,
       ${responsibleGroupSql("b.id")} AS "responsibleGroup",
       (SELECT s.name FROM (${strongestRoleSql("b.id", "app.acting_account()")}) s) AS "roleName",
       (SELECT COALESCE(json_agg(json_build_object('id', bt.id, 'name', bt.name, 'entryCount', ${ENTRY_COUNT_SQL})
                                 ORDER BY bt.position, bt.id), '[]'::json)
          FROM base_table bt WHERE bt.base_id = b.id) AS tables`;

export async function selectBase(
  client: PoolClient,
  id: string,
): Promise<Base | null> {
  const { rows } = await client.query<Base>(
    `SELECT ${COLUMNS} FROM base b WHERE b.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/** One base, archived or not; null when it does not exist for the actor. */
export function getBase(actor: Actor, baseId: string): Promise<Base | null> {
  if (!UUID.test(baseId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) => selectBase(client, baseId));
}

export async function isMember(
  client: PoolClient,
  workspaceId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ member: boolean }>(
    "SELECT app.is_workspace_member($1) AS member",
    [workspaceId],
  );
  return rows[0]!.member;
}

/** Sort key of the last entry of a page: lower-cased name, then id. */
export type BasePageCursor = { name: string; id: string };
export type BasePage = {
  items: Base[];
  /** Where the next page starts; null on the last page. */
  next: BasePageCursor | null;
};

/**
 * One page of the bases of a workspace that the actor sees, sorted by lower(name), id: those in use,
 * or the archived ones, or of those the ones where a group has a role or those in one personal area,
 * null for the ones of the team. Null when the workspace does not exist for the actor.
 */
export function listBasesPage(
  actor: Actor,
  workspaceId: string,
  input: {
    archived: boolean;
    limit: number;
    after: BasePageCursor | null;
    groupId?: string;
    personalAreaId?: string | null;
  },
): Promise<BasePage | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    if (!(await isMember(client, workspaceId))) return null;
    // One extra row tells whether another page follows.
    const { rows } = await client.query<Base & { sortName: string }>(
      `SELECT ${COLUMNS}, lower(b.name) AS "sortName"
         FROM base b
        WHERE b.workspace_id = $1 AND (b.archived_at IS NOT NULL) = $2::boolean
          AND ($3::text IS NULL OR (lower(b.name), b.id) > ($3::text, $4::uuid))
          AND ($6::uuid IS NULL OR EXISTS (
                SELECT 1 FROM place_group pg WHERE pg.place_id = b.id AND pg.group_id = $6::uuid))
          AND ($7::boolean OR (SELECT pl.area_id FROM place pl WHERE pl.id = b.id) IS NOT DISTINCT FROM $8::uuid)
        ORDER BY lower(b.name), b.id
        LIMIT $5`,
      [
        workspaceId,
        input.archived,
        input.after?.name ?? null,
        input.after?.id ?? null,
        input.limit + 1,
        input.groupId ?? null,
        input.personalAreaId === undefined,
        input.personalAreaId ?? null,
      ],
    );
    const page = rows
      .slice(0, input.limit)
      .map(({ sortName, ...base }) => ({ base, sortName }));
    const last = page.at(-1);
    return {
      items: page.map(({ base }) => base),
      next:
        rows.length > input.limit && last
          ? { name: last.sortName, id: last.base.id }
          : null,
    };
  });
}

/** A base as the sidebar and the list show it. */
export type WorkspaceBase = {
  id: string;
  name: string;
  version: number;
  archived: boolean;
  /** Never in an archived one, nor in one whose protection keeps the actor from changing it. */
  canEdit: boolean;
  canManage: boolean;
  /** In their order. */
  tables: { id: string; name: string; description: string; version: number }[];
  /** Of all tables. Null where no count was asked for. */
  entryCount: number | null;
  /** The groups with a role in it. */
  groups: { id: string; name: string }[];
};
export type WorkspaceBases = { bases: WorkspaceBase[]; canCreate: boolean };

/** What a WorkspaceBase has, of the base "b". $1 tells whether to count the entries. */
export const WORKSPACE_BASE_COLUMNS = `b.id, b.name, b.version, b.archived_at IS NOT NULL AS archived,
              b.archived_at IS NULL AND app.base_refusal(b.id) IS NULL
                AND b.id IN (SELECT app.places_with_permission('project.edit')) AS "canEdit",
              b.id IN (SELECT app.places_with_permission('project.manage')) AS "canManage",
              (SELECT COALESCE(json_agg(json_build_object('id', bt.id, 'name', bt.name,
                                        'description', bt.description, 'version', bt.version)
                                        ORDER BY bt.position, bt.id), '[]'::json)
                 FROM base_table bt WHERE bt.base_id = b.id) AS tables,
              CASE WHEN $1::boolean THEN
                (SELECT COALESCE(sum(${ENTRY_COUNT_SQL}), 0)::integer
                   FROM base_table bt WHERE bt.base_id = b.id) END AS "entryCount"`;

/**
 * All bases of the team in a workspace that the actor sees, those in use or the archived ones, and
 * whether it may create one. listOwnBases gives those in personal areas. Entries are counted on request only, because that reads them all. Null when the
 * workspace does not exist for the actor.
 */
export function getWorkspaceBases(
  actor: Actor,
  workspaceId: string,
  { archived, counts }: { archived: boolean; counts: boolean },
): Promise<WorkspaceBases | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    if (!(await isMember(client, workspaceId))) return null;
    const { rows } = await client.query<WorkspaceBase>(
      `SELECT ${WORKSPACE_BASE_COLUMNS},
              (SELECT COALESCE(json_agg(json_build_object('id', g.id, 'name', g.name)
                                        ORDER BY lower(g.name), g.id), '[]'::json)
                 FROM place_group pg JOIN account_group g ON g.id = pg.group_id
                WHERE pg.place_id = b.id) AS groups
         FROM base b
        WHERE b.workspace_id = $2 AND (b.archived_at IS NOT NULL) = $3::boolean
          AND b.id NOT IN (SELECT pl.id FROM place pl WHERE pl.area_id IS NOT NULL)
        ORDER BY lower(b.name), b.id`,
      [counts, workspaceId, archived],
    );
    return {
      bases: rows,
      canCreate: await clientHasWorkspacePermission(
        client,
        workspaceId,
        "bases.create",
      ),
    };
  });
}

export function recordBase(
  client: PoolClient,
  { id, workspaceId, version }: Pick<Base, "id" | "workspaceId" | "version">,
): Promise<void> {
  return recordChange(client, {
    workspaceId,
    projectId: id,
    objectType: "base",
    objectId: id,
    kind: "upsert",
    version,
  });
}

export type CreateBaseResult =
  | { status: "created"; base: Base }
  | {
      status:
        | "not_found"
        | "forbidden"
        | "invalid_name"
        | "invalid_description"
        | NewResponsibleGroupRefusal;
    };

/**
 * Creates a base without tables and makes the actor its manager, and with a group of the actor that
 * one responsible, which a token may not do. Needs bases.create in the workspace.
 * Inserted without RETURNING under an id made here: the row passes the SELECT policy only with the
 * first membership.
 */
export async function createBase(
  actor: Actor,
  workspaceId: string,
  input: {
    name: string;
    description?: string;
    responsibleGroup?: NewResponsibleGroup;
  },
  /** Of the base, when somebody has to know it before. */
  id: string = randomUUID(),
): Promise<CreateBaseResult> {
  const name = normalizeBaseName(input.name);
  if (name === null) return { status: "invalid_name" };
  const description = normalizeBaseDescription(input.description ?? "");
  if (description === null) return { status: "invalid_description" };
  if (!UUID.test(workspaceId)) return { status: "not_found" };
  const { responsibleGroup } = input;
  return withActingAccount<CreateBaseResult>(actor, async (client) => {
    if (!(await isMember(client, workspaceId))) return { status: "not_found" };
    if (
      !(await clientHasWorkspacePermission(
        client,
        workspaceId,
        "bases.create",
      )) ||
      (responsibleGroup && actor.tokenId !== undefined)
    ) {
      return { status: "forbidden" };
    }
    const refused =
      responsibleGroup &&
      (await lockNewResponsibleGroup(client, workspaceId, responsibleGroup));
    if (refused) return { status: refused };
    await client.query(
      "INSERT INTO base (id, workspace_id, name, description) VALUES ($1, $2, $3, $4)",
      [id, workspaceId, name, description],
    );
    await addFirstManager(client, "base", { id, workspaceId }, actor);
    if (responsibleGroup) {
      await addNewResponsibleGroup(client, id, responsibleGroup);
    }
    const base = (await selectBase(client, id))!;
    await recordBase(client, base);
    return { status: "created", base };
  });
}

export type BaseChange = {
  /** The version the change is based on. */
  version: number;
  name?: string;
  description?: string;
  /** Archiving an archived one keeps its first archive time, false brings it back. */
  archived?: boolean;
  /** One of the groups with a role in it, null for none. Not for a token. */
  responsibleGroupId?: string | null;
  /** The name of one that app and database know. */
  timeZone?: string;
};

export type ChangeBaseResult =
  | { status: "changed"; base: Base }
  | {
      status:
        | "not_found"
        | "forbidden"
        | "invalid_name"
        | "invalid_description"
        | "invalid_time_zone"
        | ResponsibleGroupRefusal
        /** Without the leads of the former group nobody else would manage it. */
        | "last_manager";
    }
  | Protected
  | VersionConflict;

/**
 * Renames, describes, archives, brings back, sets the time zone and the responsible group. Needs project.manage in
 * the base. Its tables do not count for its version.
 */
export async function changeBase(
  actor: Actor,
  baseId: string,
  change: BaseChange,
): Promise<ChangeBaseResult> {
  const name =
    change.name === undefined ? undefined : normalizeBaseName(change.name);
  if (name === null) return { status: "invalid_name" };
  const description =
    change.description === undefined
      ? undefined
      : normalizeBaseDescription(change.description);
  if (description === null) return { status: "invalid_description" };
  if (!UUID.test(baseId)) return { status: "not_found" };
  const { responsibleGroupId, timeZone } = change;
  return changingBase<ChangeBaseResult>(actor, async (client) => {
    const may = (permission: "project.view" | "project.manage") =>
      clientHasPlacePermission(client, "base", baseId, permission);
    if (!(await may("project.view"))) return { status: "not_found" };
    if (responsibleGroupId !== undefined) {
      if (actor.tokenId !== undefined) return { status: "forbidden" };
      await lockResponsibleGroup(client, baseId, responsibleGroupId);
    }
    if (!(await may("project.manage"))) return { status: "forbidden" };
    const conflict = await lockVersion(client, "base", baseId, change.version);
    if (conflict) return conflict;
    if (timeZone !== undefined && !(await isTimeZone(client, timeZone))) {
      return { status: "invalid_time_zone" };
    }
    const responsible =
      responsibleGroupId === undefined
        ? "same"
        : await checkResponsibleGroup(client, baseId, responsibleGroupId);
    if (responsible !== "same" && responsible !== "change") {
      return { status: responsible };
    }
    const before = (await selectBase(client, baseId))!;
    await client.query(
      `UPDATE base
          SET name = COALESCE($2::text, name),
              description = COALESCE($3::text, description),
              archived_at = CASE $4::boolean WHEN true THEN COALESCE(archived_at, now())
                                             WHEN false THEN NULL
                                             ELSE archived_at END,
              time_zone = COALESCE($6::text, time_zone),
              version = version + $5::integer
        WHERE id = $1`,
      [
        baseId,
        name ?? null,
        description ?? null,
        change.archived ?? null,
        // The responsible group is part of it. This only wakes the trigger, which sets the version.
        responsible === "change" ? 1 : 0,
        timeZone ?? null,
      ],
    );
    if (timeZone !== undefined && timeZone !== before.timeZone) {
      await outdateFormulas(
        client,
        before.tables.map(({ id }) => id),
      );
    }
    if (responsibleGroupId !== undefined && responsible === "change") {
      await setResponsibleGroup(client, baseId, responsibleGroupId);
    }
    const base = (await selectBase(client, baseId))!;
    await recordBase(client, base);
    return { status: "changed", base };
  }).catch((error: unknown) => {
    if (isLastManagerError(error)) return { status: "last_manager" as const };
    throw error;
  });
}
