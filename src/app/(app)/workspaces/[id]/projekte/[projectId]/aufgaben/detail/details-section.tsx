import { timeZones } from "../time-zones";
import { displayValue, labelOf } from "../values";
import type { TaskContext } from "./context";
import { editedTask } from "./edited-task";
import { ValueList } from "./value-list";

/** The values of a task below its title and description; archived fields are only read. */
export function DetailsSection(context: TaskContext) {
  const { canEdit, controls, values } = context;
  const own = controls.filter(
    ({ name }) => name !== "title" && name !== "description",
  );
  const editable = own.filter(({ archived }) => canEdit && !archived);
  const listed = own.filter((control) => !editable.includes(control));
  if (own.length === 0) return null;
  return (
    <section className="flex flex-col gap-4">
      <h3 className="text-lg font-semibold">Angaben</h3>
      {editable.length > 0 && (
        <ValueList
          task={editedTask(context, editable)}
          controls={editable}
          timeZones={timeZones()}
        />
      )}
      {listed.length > 0 && (
        <dl className="flex flex-col gap-2 text-sm">
          {listed.map((control) => (
            <div key={control.name}>
              <dt className="text-muted break-words">
                {labelOf(control)}
                {canEdit && " (archiviert)"}
              </dt>
              <dd className="break-words whitespace-pre-wrap">
                {displayValue(control, values) ?? "Leer"}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
