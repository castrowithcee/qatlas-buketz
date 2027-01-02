import { getProjectFields } from "@/lib/fields";
import {
  hasProjectPermission,
  hasWorkspacePermission,
} from "@/lib/permissions";
import type { TaskContext } from "./context";
import type { FieldSetting, FieldSettings } from "./field-tools";

/**
 * What the actor may do with each field of one's own at the task, by the name of its control. The
 * actions check every right again.
 */
export async function fieldSettings({
  actor,
  workspaceId,
  projectId,
  task,
  controls,
}: TaskContext): Promise<FieldSettings> {
  const shown = controls.filter(({ field, archived }) => field && !archived);
  const here = task.projects.find(({ id }) => id === projectId);
  const none = { projectId, project: here?.name ?? "", order: [], fields: {} };
  if (shown.length === 0) return none;
  const [ofWorkspace, ...projects] = await Promise.all([
    hasWorkspacePermission(actor, workspaceId, "workspace_catalog.manage"),
    // That of the page first.
    ...[
      projectId,
      ...task.projects.map(({ id }) => id).filter((id) => id !== projectId),
    ].map(async (id) => {
      const [manages, fields] = await Promise.all([
        hasProjectPermission(actor, id, "project.manage"),
        getProjectFields(actor, id, "task"),
      ]);
      return { id, manages, fields };
    }),
  ]);
  const current = projects[0]!;
  const settingsOf = (id: string) =>
    `/workspaces/${workspaceId}/projekte/${id}/einstellungen/felder`;
  const fields: Record<string, FieldSetting> = {};
  for (const { name, field } of shown) {
    const owner = projects.find((project) =>
      project.fields.some(({ fieldId }) => fieldId === field!.id),
    );
    const found = owner?.fields.find(({ fieldId }) => fieldId === field!.id);
    if (!owner || !found) continue;
    const bound = current.manages
      ? current.fields.find(({ fieldId }) => fieldId === field!.id)
      : undefined;
    const define = found.own ? owner.manages : ofWorkspace;
    const settings = found.own
      ? owner.manages
        ? settingsOf(owner.id)
        : undefined
      : ofWorkspace
        ? `/workspaces/${workspaceId}/felder`
        : bound && settingsOf(projectId);
    if (!define && !bound && !settings) continue;
    fields[name] = {
      id: found.fieldId,
      name: found.name,
      type: found.type,
      version: found.definitionVersion,
      options: found.options,
      ofWorkspace: !found.own,
      define,
      promote: found.own && owner.manages && ofWorkspace,
      binding: bound && {
        id: bound.id,
        version: bound.version,
        alwaysShown: bound.alwaysShown,
      },
      settings,
    };
  }
  return {
    ...none,
    order: current.manages ? current.fields.map(({ id }) => id) : [],
    fields,
  };
}
