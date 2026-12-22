import { TaskForm } from "../task-form";
import { timeZones } from "../time-zones";
import { displayValue } from "../values";
import type { TaskContext } from "./context";

/** The values of a task, for editors as one form. */
export function DetailsSection({
  workspaceId,
  projectId,
  task,
  canEdit,
  controls,
  values,
}: TaskContext) {
  // Editors see the rest in the form.
  const listed = controls.filter(
    ({ name, archived }) =>
      name !== "title" && name !== "description" && (!canEdit || archived),
  );
  if (!canEdit && listed.length === 0) return null;
  return (
    <section className="flex flex-col gap-4">
      <h3 className="text-lg font-semibold">Angaben</h3>
      {listed.length > 0 && (
        <dl className="flex flex-col gap-2 text-sm">
          {listed.map((control) => (
            <div key={control.name}>
              <dt className="text-muted break-words">{control.label}</dt>
              <dd className="break-words whitespace-pre-wrap">
                {displayValue(control, values) ?? "Leer"}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {canEdit && (
        <TaskForm
          key={task.id}
          workspaceId={workspaceId}
          projectId={projectId}
          taskId={task.id}
          version={task.version}
          controls={controls}
          values={values}
          timeZones={timeZones()}
        />
      )}
    </section>
  );
}
