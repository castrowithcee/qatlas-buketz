import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { recordChange } from "@/lib/sync";
// Not from the index of the module, which imports the fields itself.
import { recordTasks } from "@/lib/tasks/record";
import {
  managedProject,
  record,
  selectField,
  selectProjectField,
  type Field,
  type ProjectDenied,
} from "./definitions";
import type { FieldValue } from "./value";
import { checkProjectFieldValue } from "./values";

/** Taking a field from the tasks of a project. */

export type RemoveProjectFieldResult =
  | {
      status: "removed";
      /** What bindField needs to put it back where it was. */
      restore: {
        fieldId: string;
        required: boolean;
        alwaysShown: boolean;
        /** null also when the stored one is not valid any more, as it is skipped then anyway. */
        defaultValue: FieldValue;
        /** The binding it stood behind, null at the front. */
        after: string | null;
      };
      field: Field;
    }
  /** A field of the project alone: changeField with archived false brings it back. */
  | { status: "archived"; field: Field }
  | {
      status:
        | ProjectDenied
        /** The binding is not one for tasks. */
        | "not_for_tasks"
        /** Archived already: it could not be bound again. */
        | "field_archived";
    }
  /** Of the binding. */
  | VersionConflict;

/**
 * Removes the binding for tasks, all values stay. A field of this project alone is archived instead
 * and keeps its binding.
 */
export function removeProjectField(
  actor: Actor,
  projectId: string,
  bindingId: string,
  input: { version: number },
): Promise<RemoveProjectFieldResult> {
  return withActingAccount(actor, async (client) => {
    const project = await managedProject(client, projectId);
    if (project.status !== "ok") return project;
    const { workspaceId } = project;
    const found = await selectProjectField(client, project.id, bindingId);
    if (!found) return { status: "not_found" as const };
    await client.query("SELECT app.hold_field_tasks($1, $2)", [
      project.id,
      found.fieldId,
    ]);
    if (!(await selectProjectField(client, project.id, bindingId))) {
      return { status: "not_found" as const };
    }
    const conflict = await lockVersion(
      client,
      "project_field",
      bindingId,
      input.version,
    );
    if (conflict) return conflict;
    const bound = (await selectProjectField(client, project.id, bindingId))!;
    if (bound.target !== "task") return { status: "not_for_tasks" as const };
    if (bound.archived) return { status: "field_archived" as const };
    const field = (await selectField(client, workspaceId, bound.fieldId))!;

    if (field.projectId !== null) {
      await client.query(
        "UPDATE field_definition SET archived = true WHERE id = $1",
        [field.id],
      );
      const archived = (await selectField(client, workspaceId, field.id))!;
      await record(
        client,
        "field_definition",
        workspaceId,
        project.id,
        archived,
      );
      return { status: "archived" as const, field: archived };
    }

    const { rows } = await client.query<{ id: string }>(
      `SELECT o.id FROM project_field o, project_field b
        WHERE b.id = $2 AND o.project_id = $1 AND (o.position, o.id) < (b.position, b.id)
        ORDER BY o.position DESC, o.id DESC LIMIT 1`,
      [project.id, bindingId],
    );
    const checked = await checkProjectFieldValue(
      client,
      workspaceId,
      field,
      bound.defaultValue,
    );
    const unbound = await client.query<{ tasks: string[] }>(
      "SELECT app.unbind_field($1, $2) AS tasks",
      [project.id, bindingId],
    );
    await recordTasks(client, unbound.rows[0]!.tasks);
    await recordChange(client, {
      workspaceId,
      projectId: project.id,
      objectType: "project_field",
      objectId: bindingId,
      kind: "delete",
      version: bound.version,
    });
    return {
      status: "removed" as const,
      restore: {
        fieldId: field.id,
        required: bound.required,
        alwaysShown: bound.alwaysShown,
        defaultValue: checked.ok ? checked.value : null,
        after: rows[0]?.id ?? null,
      },
      field,
    };
  });
}
