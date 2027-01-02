import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { query, runAtEnd, withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import type { AdministrationDenied } from "@/lib/permissions";
import { recordChange, recordChanges } from "@/lib/sync";
// Not from the index of the module, which imports the fields itself.
import { recordTasks } from "@/lib/tasks/record";
import {
  entryActor,
  instant,
  micros,
  restorableDay,
  restorableUntil,
  utcDate,
  type EntryActor,
} from "@/lib/tasks/sql";
import {
  lockList,
  managementDenied,
  record,
  selectField,
  selectOption,
  UUID,
  withFieldTrash,
  type Field,
  type FieldOption,
} from "./definitions";
import { hasOptions, type FieldType } from "./value";
import { holdFieldTypes } from "./values";

/**
 * Deleting fields and their options, and the trash they come back from. It takes the rights of any
 * other change of a definition. The database hides what is deleted from everybody and everything (see
 * the migration delete_fields), until the time its workspace keeps the trash is over (app.trash_until)
 * and the worker deletes it for good. The names stay for the history of tasks and pages.
 *
 * A project that uses a deleted field of the workspace keeps it with its values as one of its own, and
 * goes on with that one also when the field comes back. What is told of values and projects that the
 * actor does not see is only their number, and of those in personal areas not even that.
 */

export type FieldTrashKind = "field" | "option";
export type TrashedField = {
  kind: FieldTrashKind;
  id: string;
  name: string;
  /** Of the field itself, or of the one that the option belongs to. */
  type: FieldType;
  /** The only project that the field belongs to, null for one of the workspace. */
  project: { id: string; name: string } | null;
  /** What an option belongs to, null for a field. */
  field: { id: string; name: string } | null;
  /** Null without project.history in the project of the field, like deletedBy. */
  deletedAt: string | null;
  /** Calendar date in UTC. */
  deletedOn: string;
  deletedBy: EntryActor | null;
  /** Null while nothing ends it. Without project.history only its day, at 00:00 UTC. */
  restorableUntil: string | null;
  /** What restoring it is based on. */
  version: number;
};
/** The time of the deletion in microseconds, without project.history that of its day. */
export type FieldTrashCursor = {
  key: string;
  kind: FieldTrashKind;
  id: string;
};

const SEES =
  "(f.project_id IS NULL OR f.project_id IN (SELECT app.places_with_permission('project.history')))";
const KEY = micros(
  `CASE WHEN ${SEES} THEN x.deleted_at ELSE date_trunc('day', x.deleted_at, 'UTC') END`,
);
/** Of a deleted row "x", which is the field_definition "f" itself or an option of it. */
const columns = (
  kind: FieldTrashKind,
) => `'${kind}' AS kind, x.id, x.name, f.type,
  (SELECT json_build_object('id', p.id, 'name', p.name) FROM project p WHERE p.id = f.project_id) AS project,
  ${kind === "field" ? "NULL::json" : "json_build_object('id', f.id, 'name', f.name)"} AS field,
  CASE WHEN ${SEES} THEN ${instant("x.deleted_at")} END AS "deletedAt",
  ${utcDate("x.deleted_at")} AS "deletedOn",
  CASE WHEN ${SEES} THEN ${entryActor("x", "deleted_by", "deleted_token_name")} END AS "deletedBy",
  CASE WHEN ${SEES} THEN ${restorableUntil("x.workspace_id", "x.deleted_at")}
       ELSE ${restorableDay("x.workspace_id", "x.deleted_at")} END AS "restorableUntil",
  x.version`;
/** What of it the actor could restore in the workspace $1. */
const FROM: Record<FieldTrashKind, string> = {
  field: `field_definition x JOIN field_definition f ON f.id = x.id AND f.purge_started_at IS NULL`,
  option: `field_option x JOIN field_definition f ON f.id = x.definition_id AND f.deleted_at IS NULL`,
};
const RESTORABLE = `x.workspace_id = $1 AND x.deleted_at IS NOT NULL
  AND app.trash_until(x.workspace_id, x.deleted_at) > now()
  AND CASE WHEN f.project_id IS NULL THEN (SELECT app.has_workspace_permission($1, 'workspace_catalog.manage'))
           ELSE f.project_id IN (SELECT app.places_with_permission('project.manage')) END`;

async function selectTrashed(
  client: PoolClient,
  workspaceId: string,
  kind: FieldTrashKind,
  id: string,
): Promise<TrashedField | null> {
  if (!UUID.test(workspaceId) || !UUID.test(id)) return null;
  const { rows } = await withFieldTrash(client, () =>
    client.query<TrashedField>(
      `SELECT ${columns(kind)} FROM ${FROM[kind]} WHERE ${RESTORABLE} AND x.id = $2`,
      [workspaceId, id],
    ),
  );
  return rows[0] ?? null;
}

/**
 * The deleted fields and options that the actor may restore, the last deleted one first. An option of a
 * deleted field comes back into the list with that field. Null when it is no member of the workspace.
 */
export function listFieldTrash(
  actor: Actor,
  workspaceId: string,
  input: {
    /** Only what belongs to this project alone. */
    projectId?: string;
    limit: number;
    after: FieldTrashCursor | null;
  },
): Promise<{ items: TrashedField[]; next: FieldTrashCursor | null } | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const member = await client.query<{ allowed: boolean }>(
      "SELECT app.is_workspace_member($1) AS allowed",
      [workspaceId],
    );
    if (!member.rows[0]!.allowed) return null;
    const part = (kind: FieldTrashKind) =>
      `(SELECT ${KEY} AS key, '${kind}' AS kind, x.id,
               (SELECT row_to_json(r) FROM (SELECT ${columns(kind)}) r) AS json
          FROM ${FROM[kind]}
         WHERE ${RESTORABLE} AND ($2::uuid IS NULL OR f.project_id = $2::uuid))`;
    const { rows } = await withFieldTrash(client, () =>
      client.query<{ key: string; json: TrashedField }>(
        `SELECT a.key::text AS key, a.json FROM (${part("field")} UNION ALL ${part("option")}) a
          WHERE $3::bigint IS NULL OR (a.key, a.kind, a.id) < ($3::bigint, $4::text, $5::uuid)
          ORDER BY a.key DESC, a.kind DESC, a.id DESC LIMIT $6`,
        [
          workspaceId,
          input.projectId ?? null,
          input.after?.key ?? null,
          input.after?.kind ?? null,
          input.after?.id ?? null,
          // One extra row tells whether another page follows.
          input.limit + 1,
        ],
      ),
    );
    const last = rows[input.limit - 1];
    return {
      items: rows.slice(0, input.limit).map(({ json }) => json),
      next:
        rows.length > input.limit && last
          ? { key: last.key, kind: last.json.kind, id: last.json.id }
          : null,
    };
  });
}

// What a deletion would do

/** All numbers include what the actor does not see, hidden is that part alone. */
export type ValueCounts = {
  total: number;
  tasks: number;
  projects: number;
  pages: number;
  hidden: number;
};
export type FieldDeletionPreview = {
  /** False: nothing has a value and no project uses a field of the workspace, so nothing is lost. */
  inUse: boolean;
  values: ValueCounts;
  /** Those that keep a field of the workspace as one of their own. Always none for a field of a project. */
  projects: {
    total: number;
    hidden: number;
    items: { id: string; name: string }[];
  };
  /** If it were deleted now. Null while nothing ends the trash. */
  restorableUntil: string | null;
};
export type OptionDeletionPreview = {
  /** False: it goes as a whole. Otherwise it stays as one that is not active, unless it is replaced. */
  inUse: boolean;
  values: ValueCounts;
  /** Uses in projects that have it as their default value. */
  defaults: { total: number; hidden: number };
  restorableUntil: string | null;
};

type Usage = {
  tasks: number;
  projects: number;
  pages: number;
  defaults: number;
  projectsUsing: number;
  seenValues: number;
  seenDefaults: number;
  until: string | null;
};

/** The numbers of app.field_usage together with the part that the actor sees. */
async function selectUsage(
  client: PoolClient,
  { id }: Field,
  optionId: string | null,
) {
  const { rows } = await client.query<Usage>(
    `SELECT u.tasks, u.projects, u.pages, u.defaults, u.projects_using AS "projectsUsing",
            (SELECT count(*)::integer FROM field_value v
              WHERE v.definition_id = d.id AND ($2::uuid IS NULL OR v.option_id = $2 OR $2 = ANY (v.option_ids)))
              AS "seenValues",
            (SELECT count(*)::integer FROM project_field b
              WHERE b.definition_id = d.id AND b.default_value @> to_jsonb($2::uuid)) AS "seenDefaults",
            ${restorableUntil("d.workspace_id", "now()")} AS until
       FROM field_definition d CROSS JOIN app.field_usage($1, $2) u WHERE d.id = $1`,
    [id, optionId],
  );
  const { tasks, projects, pages, seenValues, ...rest } = rows[0]!;
  const total = tasks + projects + pages;
  return {
    ...rest,
    values: {
      ...{ total, tasks, projects, pages },
      hidden: Math.max(0, total - seenValues),
    },
  };
}

export type PreviewFieldDeletionResult =
  ({ status: "ok" } & FieldDeletionPreview) | { status: AdministrationDenied };

/** What deleteField would do. Writes nothing. */
export function previewFieldDeletion(
  actor: Actor,
  workspaceId: string,
  fieldId: string,
): Promise<PreviewFieldDeletionResult> {
  return withActingAccount<PreviewFieldDeletionResult>(
    actor,
    async (client) => {
      const access = await deletable(client, actor, workspaceId, fieldId);
      if (access.status !== "ok") return access;
      const { field } = access;
      const usage = await selectUsage(client, field, null);
      const ofWorkspace = field.projectId === null;
      const { rows: items } = ofWorkspace
        ? await client.query<{ id: string; name: string }>(
            `SELECT p.id, p.name FROM project p
              WHERE p.id IN (SELECT b.project_id FROM project_field b WHERE b.definition_id = $1
                             UNION SELECT g.place_id FROM field_value v JOIN page g ON g.id = v.page_id
                                    WHERE v.definition_id = $1)
              ORDER BY lower(p.name), p.id`,
            [field.id],
          )
        : { rows: [] };
      const total = ofWorkspace ? usage.projectsUsing : 0;
      return {
        status: "ok",
        inUse: usage.values.total + total > 0,
        values: usage.values,
        projects: { total, hidden: Math.max(0, total - items.length), items },
        restorableUntil: usage.until,
      };
    },
  );
}

/** The field when the actor may delete it or its options, or why not. */
async function deletable(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  fieldId: string,
): Promise<{ status: "ok"; field: Field } | { status: AdministrationDenied }> {
  const field = await selectField(client, workspaceId, fieldId);
  if (!field) return { status: "not_found" };
  const denied = await managementDenied(
    client,
    actor,
    workspaceId,
    field.projectId,
  );
  return denied ? { status: denied } : { status: "ok", field };
}

// What a deletion and its end change, for the sequence of changes

type Changed = { id: string; version: number };
type AtProject = Changed & { projectId: string };
type Owners = {
  tasks: string[];
  projects: Changed[];
  pages: (Changed & { placeId: string })[];
};

/** Call it last. What it names may be hidden from the actor and goes nowhere else. */
async function recordOwners(
  client: PoolClient,
  workspaceId: string,
  { tasks, projects, pages }: Owners,
  bindings: (AtProject & { kind: "upsert" | "delete" })[],
): Promise<void> {
  await recordTasks(client, tasks);
  const kind = "upsert";
  const changes = [
    ...projects.map((row) => ({
      ...{ ...row, projectId: row.id, type: "project", kind },
    })),
    ...pages.map(({ placeId, ...row }) => ({
      ...{ ...row, projectId: placeId, type: "page", kind },
    })),
    ...bindings.map((row) => ({ ...row, type: "project_field" })),
  ];
  if (changes.length === 0) return;
  await runAtEnd(client, async () => {
    await client.query(
      `SELECT app.record_change($1, c."projectId", c.type, c.id, c.kind, c.version)
         FROM jsonb_to_recordset($2::jsonb) AS c (type text, id uuid, "projectId" uuid, kind text, version integer)`,
      [workspaceId, JSON.stringify(changes)],
    );
  });
}

// Fields

export type DeleteFieldResult =
  | { status: "deleted"; field: TrashedField }
  | { status: AdministrationDenied }
  | VersionConflict;

type Deleted = Owners & {
  status: "deleted";
  version: number;
  /** Of other projects, which now lead to a field of their own. */
  bindings: AtProject[];
  goneBindings: AtProject[];
  copies: (AtProject & {
    options: Changed[];
    views: Changed[];
  })[];
};

/**
 * Puts a field with its values into the trash. Each project that uses a field of the workspace gets a
 * field of its own in its place, with the same options, its use there and all values of its tasks and
 * pages, and its saved views and rules follow. Not for withSharedTransaction with other operations.
 */
export function deleteField(
  actor: Actor,
  workspaceId: string,
  fieldId: string,
  input: { version: number },
): Promise<DeleteFieldResult> {
  return withActingAccount<DeleteFieldResult>(actor, async (client) => {
    const access = await deletable(client, actor, workspaceId, fieldId);
    if (access.status !== "ok") return access;
    const { id, projectId } = access.field;
    const { rows } = await client.query<{
      result: Deleted | VersionConflict | { status: "not_found" };
    }>("SELECT app.trash_field($1, $2) AS result", [id, input.version]);
    const { result } = rows[0]!;
    if (result.status !== "deleted") return result;

    await recordOwners(client, workspaceId, result, [
      ...result.bindings.map((row) => ({ ...row, kind: "upsert" as const })),
      ...result.goneBindings.map((row) => ({
        ...{ ...row, kind: "delete" as const },
      })),
    ]);
    const turned: string[] = [];
    for (const { options, views, ...copy } of result.copies) {
      const at = { workspaceId, projectId: copy.projectId };
      await record(client, "field_definition", workspaceId, at.projectId, copy);
      await recordOptions(client, workspaceId, at.projectId, options);
      turned.push(...views.map((view) => view.id));
    }
    if (turned.length > 0) {
      await runAtEnd(client, async () => {
        await client.query("SELECT app.record_turned_views($1, $2::uuid[])", [
          id,
          turned,
        ]);
      });
    }
    await recordChange(client, {
      ...{ workspaceId, projectId, objectType: "field_definition" },
      ...{ objectId: id, kind: "delete", version: result.version },
    });
    const field = (await selectTrashed(client, workspaceId, "field", id))!;
    return { status: "deleted", field };
  });
}

export type RestoreFieldResult =
  | { status: "restored"; field: Field }
  /** not_found: also for one that is not in the trash, not any more, or that the actor may not restore. */
  | { status: AdministrationDenied }
  | VersionConflict;

/**
 * Takes a field out of the trash with the values and uses that it had there. Projects that got a field of
 * their own in its place keep that, with the values that went there. Not for withSharedTransaction with
 * other operations.
 */
export function restoreField(
  actor: Actor,
  workspaceId: string,
  fieldId: string,
  input: { version: number },
): Promise<RestoreFieldResult> {
  return withActingAccount<RestoreFieldResult>(actor, async (client) => {
    const found = await selectTrashed(client, workspaceId, "field", fieldId);
    if (!found) return { status: "not_found" };
    const projectId = found.project?.id ?? null;
    const denied = await managementDenied(
      client,
      actor,
      workspaceId,
      projectId,
    );
    if (denied) return { status: denied };
    const { rows } = await client.query<{
      result:
        | (Owners & { status: "restored"; bindings: AtProject[] })
        | VersionConflict
        | { status: "not_found" };
    }>("SELECT app.restore_field($1, $2) AS result", [found.id, input.version]);
    const { result } = rows[0]!;
    if (result.status !== "restored") return result;
    const field = (await selectField(client, workspaceId, found.id))!;
    const options = await client.query<Changed>(
      "SELECT id, version FROM field_option WHERE definition_id = $1 ORDER BY position, id",
      [field.id],
    );
    await recordOwners(
      client,
      workspaceId,
      result,
      result.bindings.map((row) => ({ ...row, kind: "upsert" })),
    );
    await record(client, "field_definition", workspaceId, projectId, field);
    await recordOptions(client, workspaceId, projectId, options.rows);
    return { status: "restored", field };
  });
}

// Options

export type PreviewOptionDeletionResult =
  | ({ status: "ok" } & OptionDeletionPreview)
  | { status: AdministrationDenied | "no_options" };

/** What deleteOption would do without a replacement. Writes nothing. */
export function previewOptionDeletion(
  actor: Actor,
  workspaceId: string,
  fieldId: string,
  optionId: string,
): Promise<PreviewOptionDeletionResult> {
  return withActingAccount<PreviewOptionDeletionResult>(
    actor,
    async (client) => {
      const access = await deletable(client, actor, workspaceId, fieldId);
      if (access.status !== "ok") return access;
      const { field } = access;
      const option = await selectOption(client, field.id, optionId);
      if (!option) return { status: "not_found" };
      if (!hasOptions(field.type)) return { status: "no_options" };
      const { values, defaults, seenDefaults, until } = await selectUsage(
        client,
        field,
        option.id,
      );
      return {
        status: "ok",
        inUse: values.total + defaults > 0,
        values,
        defaults: {
          total: defaults,
          hidden: Math.max(0, defaults - seenDefaults),
        },
        restorableUntil: until,
      };
    },
  );
}

export type DeleteOptionResult =
  /** It is in the trash. */
  | { status: "deleted"; option: TrashedField }
  /** Something still has it: it stays readable there, and changeOption with active true brings it back. */
  | { status: "deactivated"; option: FieldOption }
  | {
      status:
        | AdministrationDenied
        | "no_options"
        /** Not another active option of the same field. */
        | "invalid_replacement";
    }
  | VersionConflict;

/**
 * Deletes an option. With replaceWith everything that has it gets that one instead, also values the
 * actor does not see, and the history of the tasks tells it. Without it one in use is only deactivated.
 * Not for withSharedTransaction with other operations.
 */
export function deleteOption(
  actor: Actor,
  workspaceId: string,
  fieldId: string,
  optionId: string,
  input: { version: number; replaceWith?: string },
): Promise<DeleteOptionResult> {
  return withActingAccount<DeleteOptionResult>(actor, async (client) => {
    const access = await deletable(client, actor, workspaceId, fieldId);
    if (access.status !== "ok") return access;
    const { id: field, projectId } = access.field;
    if (!(await selectOption(client, field, optionId))) {
      return { status: "not_found" };
    }
    const { replaceWith } = input;
    if (replaceWith !== undefined && !UUID.test(replaceWith)) {
      return { status: "invalid_replacement" };
    }
    const { rows } = await client.query<{
      result:
        | (Partial<Owners> & {
            status: "deleted" | "deactivated";
            version: number;
            bindings: AtProject[];
          })
        | VersionConflict
        | { status: "not_found" | "no_options" | "invalid_replacement" };
    }>("SELECT app.delete_field_option($1, $2, $3, $4) AS result", [
      field,
      optionId,
      input.version,
      replaceWith ?? null,
    ]);
    const { result } = rows[0]!;
    if (!("bindings" in result)) return result;
    const { tasks = [], projects = [], pages = [], bindings } = result;
    await recordOwners(
      client,
      workspaceId,
      { tasks, projects, pages },
      bindings.map((row) => ({ ...row, kind: "upsert" })),
    );
    await recordChange(client, {
      ...{ workspaceId, projectId, objectType: "field_option" },
      ...{ objectId: optionId, version: result.version },
      kind: result.status === "deleted" ? "delete" : "upsert",
    });
    return result.status === "deleted"
      ? {
          status: "deleted",
          option: (await selectTrashed(
            client,
            workspaceId,
            "option",
            optionId,
          ))!,
        }
      : {
          status: "deactivated",
          option: (await selectOption(client, field, optionId))!,
        };
  });
}

export type RestoreOptionResult =
  | { status: "restored"; option: FieldOption }
  | { status: AdministrationDenied | "no_options" }
  | VersionConflict;

/** Takes an option out of the trash. It can be chosen again, values that were replaced stay as they are. */
export function restoreOption(
  actor: Actor,
  workspaceId: string,
  fieldId: string,
  optionId: string,
  input: { version: number },
): Promise<RestoreOptionResult> {
  return withActingAccount<RestoreOptionResult>(actor, async (client) => {
    await holdFieldTypes(client, [fieldId]);
    const access = await deletable(client, actor, workspaceId, fieldId);
    if (access.status !== "ok") return access;
    const { field } = access;
    await lockList(client, `field_option:${field.id}`);
    const found = await selectTrashed(client, workspaceId, "option", optionId);
    if (found?.field?.id !== field.id) return { status: "not_found" };
    if (!hasOptions(field.type)) return { status: "no_options" };
    if (found.version !== input.version) {
      return { status: "version_conflict", currentVersion: found.version };
    }
    await withFieldTrash(client, () =>
      client.query(
        "UPDATE field_option SET active = true, deleted_at = NULL, kept_in = NULL WHERE id = $1",
        [found.id],
      ),
    );
    const option = (await selectOption(client, field.id, found.id))!;
    await record(client, "field_option", workspaceId, field.projectId, option);
    return { status: "restored", option };
  });
}

const recordOptions = (
  client: PoolClient,
  workspaceId: string,
  projectId: string | null,
  options: Changed[],
) =>
  recordChanges(
    client,
    { workspaceId, projectId, objectType: "field_option", kind: "upsert" },
    options,
  );

// The end of the trash

/** Values per transaction. */
const PURGE_BATCH = 2000;

/** Deletes for good the fields whose time in the trash is over, all but their names. For the worker. */
export async function purgeTrashedFields(
  stopping: () => boolean,
): Promise<void> {
  let more = true;
  while (more && !stopping()) {
    const { rows } = await query<{ more: boolean }>(
      "SELECT app.purge_trashed_fields($1) AS more",
      [PURGE_BATCH],
    );
    more = rows[0]!.more;
  }
}
