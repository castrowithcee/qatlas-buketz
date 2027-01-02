import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import {
  clientHasProjectPermission,
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
} from "@/lib/permissions";
import { recordChanges, recordViewChange } from "@/lib/sync";
// Not from the index of the module, which imports the fields itself.
import { recordTasks } from "@/lib/tasks/record";
import {
  FIELD_COLUMNS,
  lockList,
  record,
  selectField,
  selectProjectField,
  UUID,
  type Field,
  type ProjectField,
} from "./definitions";

/**
 * What a field belongs to: a field of one project becomes one of the workspace, or a project gets a
 * field of its own in place of one of the workspace.
 */

export type PromotionDenied = {
  /** of_workspace: it belongs to the workspace already. */
  status: AdministrationDenied | "archived" | "of_workspace";
};

/** The field when the actor may make it one of the workspace, which takes both rights. */
async function promotable(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  fieldId: string,
): Promise<{ status: "ok"; field: Field } | PromotionDenied> {
  const field = await selectField(client, workspaceId, fieldId);
  if (!field) return { status: "not_found" };
  if (
    field.projectId !== null &&
    !(await clientHasProjectPermission(
      client,
      field.projectId,
      "project.manage",
    ))
  ) {
    return { status: "forbidden" };
  }
  const denied = await clientWorkspaceAdministrationDenied(
    client,
    actor,
    workspaceId,
    "workspace_catalog.manage",
  );
  if (denied) return { status: denied };
  if (field.projectId === null) return { status: "of_workspace" };
  return field.archived ? { status: "archived" } : { status: "ok", field };
}

/** The field of the workspace with this name. Nothing is told of the fields of other projects. */
async function selectNamesake(
  client: PoolClient,
  workspaceId: string,
  name: string,
): Promise<Field | null> {
  const { rows } = await client.query<Field>(
    `SELECT ${FIELD_COLUMNS} FROM field_definition f
      WHERE f.workspace_id = $1 AND f.project_id IS NULL AND NOT f.archived AND lower(f.name) = lower($2)
      ORDER BY f.id LIMIT 1`,
    [workspaceId, name],
  );
  return rows[0] ?? null;
}

const recordOptions = (
  client: PoolClient,
  workspaceId: string,
  projectId: string | null,
  options: { id: string; version: number }[],
) =>
  recordChanges(
    client,
    { workspaceId, projectId, objectType: "field_option", kind: "upsert" },
    options,
  );

export type PreviewPromotionResult =
  /** existing: the field of the workspace whose name is in the way, null when promoteField can go ahead. */
  { status: "ok"; field: Field; existing: Field | null } | PromotionDenied;

/** Whether promoteField would go through. Writes nothing. */
export function previewPromotion(
  actor: Actor,
  workspaceId: string,
  fieldId: string,
): Promise<PreviewPromotionResult> {
  return withActingAccount(actor, async (client) => {
    const access = await promotable(client, actor, workspaceId, fieldId);
    if (access.status !== "ok") return access;
    const { field } = access;
    const existing = await selectNamesake(client, workspaceId, field.name);
    return { status: "ok" as const, field, existing };
  });
}

export type PromoteFieldResult =
  | { status: "promoted"; field: Field }
  /** field: the one of the workspace that has the name already. */
  | { status: "exists"; field: Field }
  | PromotionDenied
  | VersionConflict;

/**
 * Makes a field of one project one of the workspace, which every project can use then. Its id, options,
 * values, bindings and default values stay.
 */
export function promoteField(
  actor: Actor,
  workspaceId: string,
  fieldId: string,
  input: { version: number },
): Promise<PromoteFieldResult> {
  return withActingAccount(actor, async (client) => {
    const access = await promotable(client, actor, workspaceId, fieldId);
    if (access.status !== "ok") return access;
    // As in createField, so that two of one name cannot both pass.
    await lockList(client, `field_definition:${workspaceId}`);
    const conflict = await lockVersion(
      client,
      "field_definition",
      fieldId,
      input.version,
    );
    if (conflict) return conflict;
    const { name } = (await selectField(client, workspaceId, fieldId))!;
    const existing = await selectNamesake(client, workspaceId, name);
    if (existing) return { status: "exists" as const, field: existing };
    await client.query(
      "UPDATE field_definition SET project_id = NULL WHERE id = $1",
      [fieldId],
    );
    const field = (await selectField(client, workspaceId, fieldId))!;
    // For everybody who did not see the project the options are new as well.
    const options = await client.query<{ id: string; version: number }>(
      "SELECT id, version FROM field_option WHERE definition_id = $1 ORDER BY position, id",
      [fieldId],
    );
    await record(client, "field_definition", workspaceId, null, field);
    await recordOptions(client, workspaceId, null, options.rows);
    return { status: "promoted" as const, field };
  });
}

export type DetachFieldResult =
  | {
      status: "detached";
      /** The new field of the project. */
      field: Field;
      /** With the id it had before. */
      projectField: ProjectField;
    }
  | {
      status:
        | "not_found"
        /** No such project in the workspace, or not visible to the actor. */
        | "invalid_project"
        | "forbidden"
        | "archived"
        /** The field belongs to a project alone already. */
        | "of_project"
        /** The tasks of the project do not use it. */
        | "not_bound"
        /** Rules of the project name the field, and the token may not change them. */
        | "automations_forbidden";
    }
  /** Of the field of the workspace. */
  | VersionConflict;

type Detached = {
  status: "detached";
  fieldId: string;
  projectFieldId: string;
  options: { id: string; version: number }[];
  tasks: string[];
  views: { id: string; version: number; onlyFor: string | null }[];
};

/**
 * Gives the project a field of its own in place of the one of the workspace, for its tasks alone: a
 * copy with the same options that takes over the binding and the values. A task that is in other
 * projects too keeps the value of the old field besides. The saved views and the rules of the project
 * follow. version is that of the field of the workspace, which does not change.
 */
export function detachField(
  actor: Actor,
  workspaceId: string,
  fieldId: string,
  input: { projectId: string; version: number },
): Promise<DetachFieldResult> {
  const { projectId, version } = input;
  return withActingAccount(actor, async (client) => {
    const before = await selectField(client, workspaceId, fieldId);
    if (!before) return { status: "not_found" as const };
    const project = UUID.test(projectId)
      ? await client.query(
          "SELECT 1 FROM project WHERE id = $1 AND workspace_id = $2",
          [projectId, workspaceId],
        )
      : null;
    if (!project?.rows[0]) return { status: "invalid_project" as const };
    if (
      !(await clientHasProjectPermission(client, projectId, "project.manage"))
    ) {
      return { status: "forbidden" as const };
    }
    if (before.projectId !== null) return { status: "of_project" as const };
    if (before.archived) return { status: "archived" as const };
    const { rows } = await client.query<{
      result:
        | Detached
        | VersionConflict
        | { status: "not_bound" | "automations_forbidden" };
    }>("SELECT app.detach_field($1, $2, $3) AS result", [
      fieldId,
      projectId,
      version,
    ]);
    const { result } = rows[0]!;
    if (result.status !== "detached") return result;
    const field = (await selectField(client, workspaceId, result.fieldId))!;
    const projectField = (await selectProjectField(
      client,
      projectId,
      result.projectFieldId,
    ))!;

    await recordTasks(client, result.tasks);
    await record(client, "field_definition", workspaceId, projectId, field);
    await recordOptions(client, workspaceId, projectId, result.options);
    await record(client, "project_field", workspaceId, projectId, projectField);
    for (const { id, version: viewVersion, onlyFor } of result.views) {
      await recordViewChange(client, {
        ...{ workspaceId, projectId, viewId: id, kind: "upsert", onlyFor },
        version: viewVersion,
      });
    }
    return { status: "detached" as const, field, projectField };
  });
}
