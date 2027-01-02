import { getProjectFields, listBindableFields } from "@/lib/fields";
import { hasProjectPermission } from "@/lib/permissions";
import type { TaskContext } from "./context";
import type { FieldTargetProject } from "./field-menu";

/**
 * The projects of the task that the actor may give a field, each with the fields it could take
 * over. Only those the actor sees are among the projects of a task.
 */
export async function fieldTargets({
  actor,
  task,
  controls,
}: TaskContext): Promise<FieldTargetProject[]> {
  const shown = new Set(controls.flatMap(({ field }) => field?.id ?? []));
  const targets = await Promise.all(
    task.projects.map(async ({ id, name }) => {
      if (!(await hasProjectPermission(actor, id, "project.manage"))) return [];
      const [bindable, bound] = await Promise.all([
        listBindableFields(actor, id),
        getProjectFields(actor, id, "task"),
      ]);
      const taken = new Set(bound.map(({ fieldId }) => fieldId));
      return {
        id,
        name,
        adoptable: bindable
          .filter((field) => !taken.has(field.id) && !shown.has(field.id))
          .map((field) => ({
            id: field.id,
            name: field.name,
            type: field.type,
            own: field.projectId !== null,
          })),
      };
    }),
  );
  return targets.flat();
}
