import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import type { Color } from "@/lib/catalogs";
import {
  clientHasProjectPermission,
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
} from "@/lib/permissions";
import { recordChange } from "@/lib/sync";
import type { FieldType, FieldValue } from "./value";

/** What the operations on definitions share. Internal, index.ts exports only the types and FIELD_TARGETS. */

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Field = {
  id: string;
  /** The only project that can use the field; null for a field of the workspace. */
  projectId: string | null;
  name: string;
  /** Empty without one. */
  description: string;
  type: FieldType;
  archived: boolean;
  version: number;
};

export const FIELD_COLUMNS = `f.id, f.project_id AS "projectId", f.name, f.description, f.type, f.archived, f.version`;

export async function selectField(
  client: PoolClient,
  workspaceId: string,
  fieldId: string,
): Promise<Field | null> {
  if (!UUID.test(workspaceId) || !UUID.test(fieldId)) return null;
  const result = await client.query<Field>(
    `SELECT ${FIELD_COLUMNS} FROM field_definition f WHERE f.workspace_id = $1 AND f.id = $2`,
    [workspaceId, fieldId],
  );
  return result.rows[0] ?? null;
}

/** Shows the queries in fn deleted fields and options as well. Others may follow in the same transaction. */
export async function withFieldTrash<T>(
  client: Pick<PoolClient, "query">,
  fn: () => Promise<T>,
): Promise<T> {
  const open = (value: "on" | "off") =>
    client.query("SELECT set_config('app.field_trash', $1, true)", [value]);
  await open("on");
  const result = await fn();
  await open("off");
  return result;
}

/** Why the actor may not manage a definition of this scope that it sees. */
export async function managementDenied(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  projectId: string | null,
): Promise<AdministrationDenied | null> {
  if (projectId === null) {
    return clientWorkspaceAdministrationDenied(
      client,
      actor,
      workspaceId,
      "workspace_catalog.manage",
    );
  }
  return (await clientHasProjectPermission(client, projectId, "project.manage"))
    ? null
    : "forbidden";
}

export type ProjectDenied = "not_found" | "forbidden";

/** The workspace of a project whose fields the actor may manage, or why it may not. */
export async function managedProject(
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

export function record(
  client: PoolClient,
  objectType: "field_definition" | "field_option" | "project_field",
  workspaceId: string,
  projectId: string | null,
  object: { id: string; version: number },
): Promise<void> {
  return recordChange(client, {
    workspaceId,
    projectId,
    objectType,
    objectId: object.id,
    kind: "upsert",
    version: object.version,
  });
}

/** Serializes what is judged by other rows of the same list: order and duplicates. */
export async function lockList(client: PoolClient, key: string): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    key,
  ]);
}

// Options

export type FieldOption = {
  id: string;
  name: string;
  color: Color;
  /** A name of the symbol library, null without one. */
  icon: string | null;
  active: boolean;
  version: number;
};

export const OPTION_COLUMNS = `o.id, o.name, o.color, o.icon, o.active, o.version`;

/** Not one that is deleted but still readable because of a value in a personal area. */
export async function selectOption(
  client: PoolClient,
  fieldId: string,
  optionId: string,
): Promise<FieldOption | null> {
  if (!UUID.test(optionId)) return null;
  const result = await client.query<FieldOption>(
    `SELECT ${OPTION_COLUMNS} FROM field_option o
      WHERE o.definition_id = $1 AND o.id = $2 AND o.deleted_at IS NULL`,
    [fieldId, optionId],
  );
  return result.rows[0] ?? null;
}

// Bindings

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

export const PROJECT_FIELD_COLUMNS = `b.id, b.definition_id AS "fieldId", f.name, f.description, f.type, f.archived, b.target,
       b.required, b.always_shown AS "alwaysShown", b.default_value AS "defaultValue", b.version`;
export const PROJECT_FIELD_TABLES =
  "project_field b JOIN field_definition f ON f.id = b.definition_id";

export async function selectProjectField(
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
