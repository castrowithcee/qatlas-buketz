import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { normalizeEntryName, rotatingColor, type Color } from "@/lib/catalogs";
import { withActingAccount } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import {
  clientHasProjectPermission,
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
} from "@/lib/permissions";
import { normalizeTeamspaceDescription as normalizeFieldDescription } from "@/lib/teamspaces/rules";
import {
  FIELD_COLUMNS,
  managementDenied,
  record,
  selectField,
  UUID,
  type Field,
} from "./definitions";
import {
  insertFieldOptions,
  isOptionIcon,
  type NewFieldOption,
} from "./new-options";
import { hasOptions, type FieldType, type FieldValue } from "./value";
import {
  checkProjectFieldValue,
  holdFieldTypes,
  valueAccounts,
} from "./values";

export * from "./conversion";
export { canConvert, CONVERSIONS } from "./conversion-rules";
export type { Field } from "./definitions";
export * from "./export";
export type { NewFieldOption } from "./new-options";
export * from "./page-values";
export * from "./required";
export * from "./value";
export * from "./values";

/**
 * Custom fields: definitions with their options, and their bindings to projects. A definition of
 * the workspace is seen by its members and managed with workspace_catalog.manage and a confirmed
 * TOTP. A definition of one project is seen by the members of that project and managed with
 * project.manage there, as are all bindings of the project. Ids never change, definitions are
 * archived and options deactivated instead of deleted.
 */

export type FieldOption = {
  id: string;
  name: string;
  color: Color;
  /** A name of the symbol library, null without one. */
  icon: string | null;
  active: boolean;
  version: number;
};

export const FIELD_TARGETS = ["task", "project"] as const;
export type FieldTarget = (typeof FIELD_TARGETS)[number];

/** A field in a project; name, description, type and archived are those of the definition. */
export type ProjectField = {
  id: string;
  fieldId: string;
  name: string;
  description: string;
  type: FieldType;
  archived: boolean;
  target: FieldTarget;
  required: boolean;
  /** Shown at a task also while it is empty. */
  alwaysShown: boolean;
  /**
   * Valid when it was set. Check it again with checkProjectFieldValue when applying it: its option
   * may be inactive or its account gone by then, and the field starts empty.
   */
  defaultValue: FieldValue;
  version: number;
};

const OPTION_COLUMNS = `o.id, o.name, o.color, o.icon, o.active, o.version`;
const PROJECT_FIELD_COLUMNS = `b.id, b.definition_id AS "fieldId", f.name, f.description, f.type, f.archived, b.target,
       b.required, b.always_shown AS "alwaysShown", b.default_value AS "defaultValue", b.version`;
const PROJECT_FIELD_TABLES =
  "project_field b JOIN field_definition f ON f.id = b.definition_id";

/** One page of a list; next is the sort key of its last entry, null on the last page. */
export type Page<T, Cursor> = { items: T[]; next: Cursor | null };
export type NameCursor = { name: string; id: string };
export type PositionCursor = { position: string; id: string };

/** Cuts the extra row that tells whether another page follows, and the sort key off every row. */
function toPage<T extends { id: string }>(
  rows: (T & { sortKey: string })[],
  limit: number,
): { items: T[]; last: { sortKey: string; id: string } | null } {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => {
      const item: T & { sortKey?: string } = { ...row };
      delete item.sortKey;
      return item;
    }),
    last:
      rows.length > limit && last
        ? { sortKey: last.sortKey, id: last.id }
        : null,
  };
}

async function isWorkspaceMember(
  client: PoolClient,
  workspaceId: string,
): Promise<boolean> {
  if (!UUID.test(workspaceId)) return false;
  const result = await client.query<{ allowed: boolean }>(
    "SELECT app.is_workspace_member($1) AS allowed",
    [workspaceId],
  );
  return result.rows[0]!.allowed;
}

/** Serializes what is judged by other rows of the same list: order and duplicates. */
async function lockList(client: PoolClient, key: string): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    key,
  ]);
}

// Definitions

/**
 * The definitions the actor sees in a workspace, archived ones included, sorted by lower(name),
 * id. Null when it is no member of the workspace.
 */
export function listFieldsPage(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: NameCursor | null },
): Promise<Page<Field, NameCursor> | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await isWorkspaceMember(client, workspaceId))) return null;
    const result = await client.query<Field & { sortKey: string }>(
      `SELECT ${FIELD_COLUMNS}, lower(f.name) AS "sortKey"
         FROM field_definition f
        WHERE f.workspace_id = $1
          AND ($2::text IS NULL OR (lower(f.name), f.id) > ($2::text, $3::uuid))
        ORDER BY lower(f.name), f.id
        LIMIT $4`,
      [
        workspaceId,
        input.after?.name ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const { items, last } = toPage<Field>(result.rows, input.limit);
    return { items, next: last && { name: last.sortKey, id: last.id } };
  });
}

export type WorkspaceFields = {
  workspaceName: string;
  fields: (Field & {
    options: FieldOption[];
    /** The projects that carry the field, of those the actor sees. */
    usedIn: { id: string; name: string }[];
  })[];
  /** Null when the actor may manage the fields. */
  denied: Exclude<AdministrationDenied, "not_found"> | null;
};

/**
 * What the field page of a workspace shows: the definitions of the workspace itself, not those of
 * a project, active ones first, with their options. Null when the actor is no member.
 */
export function getWorkspaceFields(
  actor: Actor,
  workspaceId: string,
): Promise<WorkspaceFields | null> {
  return withActingAccount(actor, async (client) => {
    const denied = await clientWorkspaceAdministrationDenied(
      client,
      actor,
      workspaceId,
      "workspace_catalog.manage",
    );
    if (denied === "not_found") return null;
    const workspace = await client.query<{ name: string }>(
      "SELECT name FROM workspace WHERE id = $1",
      [workspaceId],
    );
    const result = await client.query<WorkspaceFields["fields"][number]>(
      `SELECT ${FIELD_COLUMNS},
              (SELECT COALESCE(json_agg(json_build_object(
                        'id', o.id, 'name', o.name, 'color', o.color, 'icon', o.icon,
                        'active', o.active, 'version', o.version)
                      ORDER BY o.position, o.id), '[]'::json)
                 FROM field_option o WHERE o.definition_id = f.id) AS options,
              (SELECT COALESCE(json_agg(json_build_object('id', p.id, 'name', p.name)
                      ORDER BY lower(p.name), p.id), '[]'::json)
                 FROM project p
                WHERE EXISTS (SELECT 1 FROM project_field b
                               WHERE b.definition_id = f.id AND b.project_id = p.id)) AS "usedIn"
         FROM field_definition f
        WHERE f.workspace_id = $1 AND f.project_id IS NULL
        ORDER BY f.archived, lower(f.name), f.id`,
      [workspaceId],
    );
    return {
      workspaceName: workspace.rows[0]!.name,
      fields: result.rows,
      denied,
    };
  });
}

export type CreateFieldResult =
  /** options: those that were sent, in their order. */
  | { status: "created"; field: Field; options: FieldOption[] }
  | {
      status:
        | AdministrationDenied
        | "invalid_name"
        | "invalid_description"
        | "invalid_project"
        /** Of a type without options, a name that is none, or two alike. */
        | "invalid_options"
        | "invalid_icon";
    }
  /** With uniqueName alone: a field of this name can be used already. */
  | { status: "exists"; field: Field };

/**
 * Creates a definition for the workspace or, with projectId, for one of its projects, with its options in one
 * transaction.
 */
export async function createField(
  actor: Actor,
  workspaceId: string,
  input: {
    name: string;
    description?: string;
    type: FieldType;
    projectId: string | null;
    uniqueName?: boolean;
    options?: NewFieldOption[];
  },
): Promise<CreateFieldResult> {
  const name = normalizeEntryName(input.name);
  if (!name) return { status: "invalid_name" };
  const description = normalizeFieldDescription(input.description ?? "");
  if (description === null) return { status: "invalid_description" };
  const options: NewFieldOption[] = [];
  const names = new Set<string>();
  for (const option of input.options ?? []) {
    const optionName = normalizeEntryName(option.name);
    if (!optionName || names.has(optionName.toLowerCase())) {
      return { status: "invalid_options" };
    }
    if (!isOptionIcon(option.icon)) return { status: "invalid_icon" };
    names.add(optionName.toLowerCase());
    options.push({ ...option, name: optionName });
  }
  if (options.length > 0 && !hasOptions(input.type)) {
    return { status: "invalid_options" };
  }
  return withActingAccount(actor, async (client) => {
    if (!(await isWorkspaceMember(client, workspaceId))) {
      return { status: "not_found" as const };
    }
    const { projectId } = input;
    if (projectId !== null) {
      const project = UUID.test(projectId)
        ? await client.query(
            "SELECT id FROM project WHERE id = $1 AND workspace_id = $2",
            [projectId, workspaceId],
          )
        : null;
      if (!project?.rows[0]) return { status: "invalid_project" as const };
    }
    const denied = await managementDenied(
      client,
      actor,
      workspaceId,
      projectId,
    );
    if (denied) return { status: denied };
    if (input.uniqueName) {
      await lockList(client, `field_definition:${workspaceId}`);
      // Row security keeps out what the actor must not learn of. A field of another project does not collide.
      const same = await client.query<Field>(
        `SELECT ${FIELD_COLUMNS} FROM field_definition f
          WHERE f.workspace_id = $1 AND lower(f.name) = lower($2)
            AND ($3::uuid IS NULL OR f.project_id IS NULL OR f.project_id = $3)
          ORDER BY f.archived, f.id LIMIT 1`,
        [workspaceId, name, projectId],
      );
      if (same.rows[0]) {
        return { status: "exists" as const, field: same.rows[0] };
      }
    }
    const id = randomUUID();
    await client.query(
      "INSERT INTO field_definition (id, workspace_id, project_id, name, description, type) VALUES ($1, $2, $3, $4, $5, $6)",
      [id, workspaceId, projectId, name, description, input.type],
    );
    const field = (await selectField(client, workspaceId, id))!;
    await record(client, "field_definition", workspaceId, projectId, field);
    await insertFieldOptions(client, workspaceId, projectId, id, options);
    const made = await client.query<FieldOption>(
      `SELECT ${OPTION_COLUMNS} FROM field_option o WHERE o.definition_id = $1 ORDER BY o.position, o.id`,
      [id],
    );
    return { status: "created" as const, field, options: made.rows };
  });
}

export type ChangeFieldResult =
  | { status: "changed"; field: Field }
  | {
      status:
        | AdministrationDenied
        | "invalid_name"
        | "invalid_description"
        | "type_change";
    }
  | VersionConflict;

/**
 * Renames, describes, archives or brings back. A type is only accepted when it is the current one, another one
 * needs convertField.
 */
export async function changeField(
  actor: Actor,
  workspaceId: string,
  fieldId: string,
  change: {
    version: number;
    name?: string;
    description?: string;
    archived?: boolean;
    type?: FieldType;
  },
): Promise<ChangeFieldResult> {
  const name =
    change.name === undefined ? undefined : normalizeEntryName(change.name);
  if (name === null) return { status: "invalid_name" };
  const description =
    change.description === undefined
      ? undefined
      : normalizeFieldDescription(change.description);
  if (description === null) return { status: "invalid_description" };
  return withActingAccount(actor, async (client) => {
    const before = await selectField(client, workspaceId, fieldId);
    if (!before) return { status: "not_found" as const };
    const denied = await managementDenied(
      client,
      actor,
      workspaceId,
      before.projectId,
    );
    if (denied) return { status: denied };
    if (change.type !== undefined && change.type !== before.type) {
      return { status: "type_change" as const };
    }
    const conflict = await lockVersion(
      client,
      "field_definition",
      fieldId,
      change.version,
    );
    if (conflict) return conflict;
    await client.query(
      `UPDATE field_definition
          SET name = COALESCE($2::text, name), archived = COALESCE($3::boolean, archived),
              description = COALESCE($4::text, description)
        WHERE id = $1`,
      [fieldId, name ?? null, change.archived ?? null, description ?? null],
    );
    const field = (await selectField(client, workspaceId, fieldId))!;
    await record(
      client,
      "field_definition",
      workspaceId,
      field.projectId,
      field,
    );
    return { status: "changed" as const, field };
  });
}

// Options

/** The options of a definition in their order, inactive ones included. Null without the field. */
export function listOptionsPage(
  actor: Actor,
  workspaceId: string,
  fieldId: string,
  input: { limit: number; after: PositionCursor | null },
): Promise<Page<FieldOption, PositionCursor> | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await selectField(client, workspaceId, fieldId))) return null;
    const result = await client.query<FieldOption & { sortKey: string }>(
      `SELECT ${OPTION_COLUMNS}, o.position::text AS "sortKey"
         FROM field_option o
        WHERE o.definition_id = $1
          AND ($2::numeric IS NULL OR (o.position, o.id) > ($2::numeric, $3::uuid))
        ORDER BY o.position, o.id
        LIMIT $4`,
      [
        fieldId,
        input.after?.position ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const { items, last } = toPage<FieldOption>(result.rows, input.limit);
    return { items, next: last && { position: last.sortKey, id: last.id } };
  });
}

async function selectOption(
  client: PoolClient,
  fieldId: string,
  optionId: string,
): Promise<FieldOption | null> {
  if (!UUID.test(optionId)) return null;
  const result = await client.query<FieldOption>(
    `SELECT ${OPTION_COLUMNS} FROM field_option o WHERE o.definition_id = $1 AND o.id = $2`,
    [fieldId, optionId],
  );
  return result.rows[0] ?? null;
}

export type CreateOptionResult =
  | { status: "created"; option: FieldOption }
  | {
      status:
        AdministrationDenied | "invalid_name" | "invalid_icon" | "no_options";
    };

/** Adds an active option at the end. Without a color it gets one in turn. */
export async function createOption(
  actor: Actor,
  workspaceId: string,
  fieldId: string,
  input: NewFieldOption,
): Promise<CreateOptionResult> {
  const name = normalizeEntryName(input.name);
  if (!name) return { status: "invalid_name" };
  if (!isOptionIcon(input.icon)) return { status: "invalid_icon" };
  return withActingAccount(actor, async (client) => {
    await holdFieldTypes(client, [fieldId]);
    const field = await selectField(client, workspaceId, fieldId);
    if (!field) return { status: "not_found" as const };
    const denied = await managementDenied(
      client,
      actor,
      workspaceId,
      field.projectId,
    );
    if (denied) return { status: denied };
    if (!hasOptions(field.type)) return { status: "no_options" as const };
    await lockList(client, `field_option:${field.id}`);
    const id = randomUUID();
    const color =
      input.color ??
      rotatingColor(
        (
          await client.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM field_option WHERE definition_id = $1",
            [field.id],
          )
        ).rows[0]!.count,
      );
    await client.query(
      `INSERT INTO field_option (id, workspace_id, definition_id, name, color, icon, position)
       SELECT $1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::text, COALESCE(max(position), 0) + 1
         FROM field_option WHERE definition_id = $3`,
      [id, workspaceId, field.id, name, color, input.icon ?? null],
    );
    const option = (await selectOption(client, field.id, id))!;
    await record(client, "field_option", workspaceId, field.projectId, option);
    return { status: "created" as const, option };
  });
}

export type ChangeOptionResult =
  | { status: "changed"; option: FieldOption }
  | {
      status:
        | AdministrationDenied
        | "invalid_name"
        | "invalid_icon"
        | "no_options"
        | "invalid_after";
    }
  | VersionConflict;

/** Renames, recolors, sets the icon (null: none), moves behind another option (null: to the front), (de)activates. */
export async function changeOption(
  actor: Actor,
  workspaceId: string,
  fieldId: string,
  optionId: string,
  change: {
    version: number;
    name?: string;
    color?: Color;
    icon?: string | null;
    active?: boolean;
    after?: string | null;
  },
): Promise<ChangeOptionResult> {
  const name =
    change.name === undefined ? undefined : normalizeEntryName(change.name);
  if (name === null) return { status: "invalid_name" };
  if (!isOptionIcon(change.icon)) return { status: "invalid_icon" };
  return withActingAccount(actor, async (client) => {
    await holdFieldTypes(client, [fieldId]);
    const field = await selectField(client, workspaceId, fieldId);
    if (!field || !(await selectOption(client, field.id, optionId))) {
      return { status: "not_found" as const };
    }
    const denied = await managementDenied(
      client,
      actor,
      workspaceId,
      field.projectId,
    );
    if (denied) return { status: denied };
    // Those of a former type only keep the history readable.
    if (!hasOptions(field.type)) return { status: "no_options" as const };
    await lockList(client, `field_option:${field.id}`);
    const conflict = await lockVersion(
      client,
      "field_option",
      optionId,
      change.version,
    );
    if (conflict) return conflict;
    let position: string | null = null;
    if (change.after !== undefined) {
      position = await positionBehind(
        client,
        {
          table: "field_option",
          ownerColumn: "definition_id",
          ownerId: field.id,
        },
        optionId,
        change.after,
      );
      if (position === null) return { status: "invalid_after" as const };
    }
    await client.query(
      `UPDATE field_option
          SET name = COALESCE($2::text, name), color = COALESCE($3::text, color),
              active = COALESCE($4::boolean, active), position = COALESCE($5::numeric, position),
              icon = CASE WHEN $6::boolean THEN $7::text ELSE icon END
        WHERE id = $1`,
      [
        optionId,
        name ?? null,
        change.color ?? null,
        change.active ?? null,
        position,
        change.icon !== undefined,
        change.icon ?? null,
      ],
    );
    const option = (await selectOption(client, field.id, optionId))!;
    await record(client, "field_option", workspaceId, field.projectId, option);
    return { status: "changed" as const, option };
  });
}

// Bindings

/**
 * The fields of a project in their order. Null when the actor does not see the project.
 */
export function listProjectFieldsPage(
  actor: Actor,
  projectId: string,
  input: { limit: number; after: PositionCursor | null },
): Promise<Page<ProjectField, PositionCursor> | null> {
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasProjectPermission(client, projectId, "project.view"))
    ) {
      return null;
    }
    const result = await client.query<ProjectField & { sortKey: string }>(
      `SELECT ${PROJECT_FIELD_COLUMNS}, b.position::text AS "sortKey"
         FROM ${PROJECT_FIELD_TABLES}
        WHERE b.project_id = $1
          AND ($2::numeric IS NULL OR (b.position, b.id) > ($2::numeric, $3::uuid))
        ORDER BY b.position, b.id
        LIMIT $4`,
      [
        projectId,
        input.after?.position ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const { items, last } = toPage<ProjectField>(result.rows, input.limit);
    return { items, next: last && { position: last.sortKey, id: last.id } };
  });
}

/** A field in a project with the options of its definition, inactive ones included. */
export type ProjectFieldWithOptions = ProjectField & {
  /** Whether the definition belongs to this project alone. */
  own: boolean;
  definitionVersion: number;
  options: FieldOption[];
};

/** All fields that the tasks of a project or the project itself carry, in their order. */
export function getProjectFields(
  actor: Actor,
  projectId: string,
  target: FieldTarget,
): Promise<ProjectFieldWithOptions[]> {
  if (!UUID.test(projectId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const result = await client.query<ProjectFieldWithOptions>(
      `SELECT ${PROJECT_FIELD_COLUMNS},
              f.project_id IS NOT NULL AS own, f.version AS "definitionVersion",
              (SELECT COALESCE(json_agg(json_build_object(
                        'id', o.id, 'name', o.name, 'color', o.color, 'icon', o.icon,
                        'active', o.active, 'version', o.version)
                      ORDER BY o.position, o.id), '[]'::json)
                 FROM field_option o WHERE o.definition_id = f.id) AS options
         FROM ${PROJECT_FIELD_TABLES}
        WHERE b.project_id = $1 AND b.target = $2
        ORDER BY b.position, b.id`,
      [projectId, target],
    );
    return result.rows;
  });
}

/**
 * The definitions that can be bound in a project: those of its workspace and its own, without
 * archived ones. Empty when the actor does not see the project.
 */
export function listBindableFields(
  actor: Actor,
  projectId: string,
): Promise<Field[]> {
  if (!UUID.test(projectId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const result = await client.query<Field>(
      `SELECT ${FIELD_COLUMNS}
         FROM project p
         JOIN field_definition f ON f.workspace_id = p.workspace_id
        WHERE p.id = $1 AND NOT f.archived
          AND (f.project_id IS NULL OR f.project_id = p.id)
        ORDER BY lower(f.name), f.id`,
      [projectId],
    );
    return result.rows;
  });
}

/** The accounts that the values and default values of a project's own fields name. */
export function listProjectFieldAccounts(
  actor: Actor,
  projectId: string,
): Promise<{ id: string; name: string }[]> {
  if (!UUID.test(projectId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const defaults = await client.query<{ id: string; name: string }>(
      `SELECT DISTINCT u.id, u.name
         FROM ${PROJECT_FIELD_TABLES}
         JOIN auth_user u ON u.id::text = b.default_value #>> '{}'
        WHERE b.project_id = $1 AND f.type = 'person'`,
      [projectId],
    );
    const values = await valueAccounts(client, {
      column: "project_id",
      id: projectId,
    });
    return [...defaults.rows, ...values];
  });
}

async function selectProjectField(
  client: PoolClient,
  projectId: string,
  bindingId: string,
): Promise<ProjectField | null> {
  if (!UUID.test(bindingId)) return null;
  const result = await client.query<ProjectField>(
    `SELECT ${PROJECT_FIELD_COLUMNS} FROM ${PROJECT_FIELD_TABLES}
      WHERE b.project_id = $1 AND b.id = $2`,
    [projectId, bindingId],
  );
  return result.rows[0] ?? null;
}

type ProjectDenied = "not_found" | "forbidden";

/** The workspace of a project whose fields the actor may manage, or why it may not. */
async function managedProject(
  client: PoolClient,
  projectId: string,
): Promise<
  { status: "ok"; id: string; workspaceId: string } | { status: ProjectDenied }
> {
  const result = UUID.test(projectId)
    ? await client.query<{ id: string; workspaceId: string }>(
        `SELECT id, workspace_id AS "workspaceId" FROM project WHERE id = $1`,
        [projectId],
      )
    : null;
  const project = result?.rows[0];
  if (!project) return { status: "not_found" };
  return (await clientHasProjectPermission(client, projectId, "project.manage"))
    ? { status: "ok", ...project }
    : { status: "forbidden" };
}

const defaultParameter = (value: FieldValue) =>
  value === null ? null : JSON.stringify(value);

export type BindFieldResult =
  | { status: "created"; projectField: ProjectField }
  | {
      status:
        | ProjectDenied
        /** No such field for this project, or not visible to the actor. */
        | "invalid_field"
        | "archived"
        | "already_bound";
    }
  | { status: "invalid_default"; message: string };

/** Binds a field of the workspace or of this project, as the last one in the order. */
export function bindField(
  actor: Actor,
  projectId: string,
  input: {
    fieldId: string;
    target: FieldTarget;
    required: boolean;
    alwaysShown?: boolean;
    defaultValue: unknown;
  },
): Promise<BindFieldResult> {
  return withActingAccount(actor, async (client) => {
    const project = await managedProject(client, projectId);
    if (project.status !== "ok") return project;
    const { workspaceId } = project;
    await holdFieldTypes(client, [input.fieldId]);
    const field = await selectField(client, workspaceId, input.fieldId);
    if (
      !field ||
      (field.projectId !== null && field.projectId !== project.id)
    ) {
      return { status: "invalid_field" as const };
    }
    if (field.archived) return { status: "archived" as const };
    const checked = await checkProjectFieldValue(
      client,
      workspaceId,
      field,
      input.defaultValue,
    );
    if (!checked.ok) {
      return { status: "invalid_default" as const, message: checked.message };
    }
    return insertBinding(client, workspaceId, project.id, field.id, {
      ...input,
      defaultValue: checked.value,
    });
  });
}

/** Binds a field that the caller has checked, as the last one in the order. */
async function insertBinding(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
  fieldId: string,
  input: {
    target: FieldTarget;
    required: boolean;
    alwaysShown?: boolean;
    defaultValue: FieldValue;
  },
): Promise<
  | { status: "created"; projectField: ProjectField }
  | { status: "already_bound" }
> {
  await lockList(client, `project_field:${projectId}`);
  const bound = await client.query(
    "SELECT id FROM project_field WHERE project_id = $1 AND definition_id = $2 AND target = $3",
    [projectId, fieldId, input.target],
  );
  if (bound.rows[0]) return { status: "already_bound" };
  const id = randomUUID();
  await client.query(
    `INSERT INTO project_field
       (id, workspace_id, project_id, definition_id, target, required, default_value, always_shown, position)
     SELECT $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::boolean, $7::jsonb, $8::boolean,
            COALESCE(max(position), 0) + 1
       FROM project_field WHERE project_id = $3`,
    [
      id,
      workspaceId,
      projectId,
      fieldId,
      input.target,
      input.required,
      defaultParameter(input.defaultValue),
      input.alwaysShown ?? false,
    ],
  );
  const projectField = (await selectProjectField(client, projectId, id))!;
  await record(client, "project_field", workspaceId, projectId, projectField);
  return { status: "created", projectField };
}

export type AddTaskFieldResult =
  | { status: "added"; fieldId: string }
  | {
      status:
        | ProjectDenied
        | "invalid_field"
        | "archived"
        | "already_bound"
        | "invalid_name"
        | "invalid_options"
        | "invalid_icon";
    };

/**
 * Gives the tasks of a project a field from one of them: one that can be bound, or a new one of this
 * project alone. All of it or nothing. A task that is not in the project is like one that does not exist.
 */
export function addTaskField(
  actor: Actor,
  projectId: string,
  taskId: string,
  input:
    | { fieldId: string }
    | {
        name: string;
        type: FieldType;
        /** A text is the name alone. Of several with one name the first counts, blank ones are left out. */
        options?: (string | NewFieldOption)[];
      },
): Promise<AddTaskFieldResult> {
  return withActingAccount(actor, async (client) => {
    const project = await managedProject(client, projectId);
    if (project.status !== "ok") return project;
    const { workspaceId } = project;
    const task = UUID.test(taskId)
      ? await client.query(
          `SELECT 1 FROM task_project tp JOIN task t ON t.id = tp.task_id
            WHERE tp.project_id = $1 AND tp.task_id = $2 AND t.deleted_at IS NULL`,
          [project.id, taskId],
        )
      : null;
    if (!task?.rows[0]) return { status: "not_found" as const };
    let fieldId: string;
    if ("fieldId" in input) {
      await holdFieldTypes(client, [input.fieldId]);
      const field = await selectField(client, workspaceId, input.fieldId);
      if (
        !field ||
        (field.projectId !== null && field.projectId !== project.id)
      ) {
        return { status: "invalid_field" as const };
      }
      if (field.archived) return { status: "archived" as const };
      fieldId = field.id;
    } else {
      const name = normalizeEntryName(input.name);
      if (!name) return { status: "invalid_name" as const };
      const given = new Map<string, NewFieldOption>();
      for (const raw of hasOptions(input.type) ? (input.options ?? []) : []) {
        const option = typeof raw === "string" ? { name: raw } : raw;
        const key = option.name.trim();
        if (key && !given.has(key)) given.set(key, option);
      }
      const options: NewFieldOption[] = [];
      for (const option of given.values()) {
        const optionName = normalizeEntryName(option.name);
        if (!optionName) return { status: "invalid_options" as const };
        if (!isOptionIcon(option.icon)) {
          return { status: "invalid_icon" as const };
        }
        options.push({ ...option, name: optionName });
      }
      // Without an option the new field could not be filled.
      if (hasOptions(input.type) && !options.length) {
        return { status: "invalid_options" as const };
      }
      fieldId = randomUUID();
      await client.query(
        "INSERT INTO field_definition (id, workspace_id, project_id, name, description, type) VALUES ($1, $2, $3, $4, '', $5)",
        [fieldId, workspaceId, project.id, name, input.type],
      );
      const field = (await selectField(client, workspaceId, fieldId))!;
      await record(client, "field_definition", workspaceId, project.id, field);
      await insertFieldOptions(
        client,
        workspaceId,
        project.id,
        fieldId,
        options,
      );
    }
    const bound = await insertBinding(
      client,
      workspaceId,
      project.id,
      fieldId,
      {
        target: "task",
        required: false,
        defaultValue: null,
      },
    );
    return bound.status === "created"
      ? { status: "added" as const, fieldId }
      : bound;
  });
}

export type ChangeProjectFieldResult =
  | { status: "changed"; projectField: ProjectField }
  | { status: ProjectDenied | "invalid_after" }
  | { status: "invalid_default"; message: string }
  | VersionConflict;

/** Changes required, shown while empty, default value (null: none) and order (after null: to the front). */
export function changeProjectField(
  actor: Actor,
  projectId: string,
  bindingId: string,
  change: {
    version: number;
    required?: boolean;
    alwaysShown?: boolean;
    defaultValue?: unknown;
    after?: string | null;
  },
): Promise<ChangeProjectFieldResult> {
  return withActingAccount(actor, async (client) => {
    const project = await managedProject(client, projectId);
    if (project.status !== "ok") return project;
    const { workspaceId } = project;
    await lockList(client, `project_field:${project.id}`);
    const bound = await selectProjectField(client, project.id, bindingId);
    if (!bound) return { status: "not_found" as const };
    await holdFieldTypes(client, [bound.fieldId]);
    const conflict = await lockVersion(
      client,
      "project_field",
      bindingId,
      change.version,
    );
    if (conflict) return conflict;
    const before = (await selectProjectField(client, project.id, bindingId))!;
    let defaultValue = before.defaultValue;
    if (change.defaultValue !== undefined) {
      const checked = await checkProjectFieldValue(
        client,
        workspaceId,
        { id: before.fieldId, type: before.type },
        change.defaultValue,
      );
      if (!checked.ok) {
        return { status: "invalid_default" as const, message: checked.message };
      }
      defaultValue = checked.value;
    }
    let position: string | null = null;
    if (change.after !== undefined) {
      position = await positionBehind(
        client,
        {
          table: "project_field",
          ownerColumn: "project_id",
          ownerId: project.id,
        },
        bindingId,
        change.after,
      );
      if (position === null) return { status: "invalid_after" as const };
    }
    await client.query(
      `UPDATE project_field
          SET required = COALESCE($2::boolean, required), default_value = $3::jsonb,
              position = COALESCE($4::numeric, position),
              always_shown = COALESCE($5::boolean, always_shown)
        WHERE id = $1`,
      [
        bindingId,
        change.required ?? null,
        defaultParameter(defaultValue),
        position,
        change.alwaysShown ?? null,
      ],
    );
    const projectField = (await selectProjectField(
      client,
      project.id,
      bindingId,
    ))!;
    await record(
      client,
      "project_field",
      workspaceId,
      project.id,
      projectField,
    );
    return { status: "changed" as const, projectField };
  });
}
