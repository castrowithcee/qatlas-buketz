import type { FieldLinks } from "@/app/_ui/display-context";
import { fieldKey } from "@/app/_ui/display-options";
import type { Actor } from "@/lib/auth/actor";
import { projectFieldsPath, workspaceFieldsPath } from "@/lib/auth/routes";
import { getProjectFields, getWorkspaceFields } from "@/lib/fields";
import { hasProjectPermission } from "@/lib/permissions";

/**
 * The page on which the account can edit the field of a column: the fields of the workspace, or
 * those of the project. A field without an entry is not the account's to edit.
 */
export async function fieldLinks(
  actor: Actor,
  workspaceId: string,
  /** Of the tasks in the table, when they are of one project. */
  projectId?: string,
): Promise<FieldLinks> {
  const catalog = await getWorkspaceFields(actor, workspaceId);
  const manages =
    projectId !== undefined &&
    (await hasProjectPermission(actor, projectId, "project.manage"));
  const own = manages ? await getProjectFields(actor, projectId, "task") : [];
  const shared = catalog?.denied === null ? catalog.fields : [];
  return Object.fromEntries([
    ...own.map((field) => [
      fieldKey(field),
      projectFieldsPath(workspaceId, projectId!),
    ]),
    ...shared.map(({ id }) => [
      fieldKey({ fieldId: id }),
      workspaceFieldsPath(workspaceId),
    ]),
  ]);
}
