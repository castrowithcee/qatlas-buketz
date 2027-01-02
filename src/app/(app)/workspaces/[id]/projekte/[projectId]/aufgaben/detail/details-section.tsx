import { FieldDescription } from "@/app/_ui/field-description";
import { propertyName, propertyRow } from "@/app/_ui/property";
import { timeZones } from "../time-zones";
import { deadlineText, displayValue, isEmpty, labelOf } from "../values";
import type { TaskContext } from "./context";
import { editedTask } from "./edited-task";
import { fieldSettings } from "./field-settings";
import { fieldTargets } from "./field-targets";
import { ValueList } from "./value-list";
import { ValueText } from "./value-text";

/** What comes first, the others follow as they are. */
const ORDER = [
  "status",
  "assignee",
  "agent",
  "planned",
  "deadline",
  "priority",
  "labels",
  "type",
];
const rank = (name: string) => ORDER.indexOf(name) + 1 || Infinity;

/** The values of a task besides its title and description; archived fields are only read. */
export async function DetailsSection(context: TaskContext) {
  const { canEdit, controls, values, statuses, lists } = context;
  const own = controls
    .filter(({ name }) => name !== "title" && name !== "description")
    .sort((a, b) => rank(a.name) - rank(b.name) || 0);
  const editable = own.filter(({ archived }) => canEdit && !archived);
  // An empty field of one's own only shows while the task needs it or a manager wants it to.
  const listed = own.filter(
    (control) =>
      !editable.includes(control) &&
      (!control.field ||
        control.missing ||
        (control.alwaysShown && !control.archived) ||
        !isEmpty(control, values)),
  );
  if (own.length === 0) return null;
  const { task } = context;
  const deadline = own.find(({ name }) => name === "deadline");
  // By its text, so that a value just changed is not marked before the server has judged it.
  const late =
    deadline &&
    task.deadline &&
    deadlineText(task.deadline, task.statusCategory).overdue
      ? (displayValue(deadline, values) ?? undefined)
      : undefined;
  return (
    <section
      aria-label="Angaben"
      className="item-wide:border-line item-wide:rounded-content item-wide:col-start-2 item-wide:row-span-2 item-wide:row-start-1 item-wide:self-start item-wide:border item-wide:px-4 item-wide:py-2 @container flex flex-col"
    >
      {editable.length > 0 && (
        <ValueList
          task={editedTask(context, editable)}
          controls={own}
          statuses={statuses}
          timeZones={timeZones()}
          late={late}
          adding={await fieldTargets(context)}
          settings={await fieldSettings(context)}
          lists={lists}
        />
      )}
      {listed.length > 0 && (
        <dl className="flex flex-col">
          {listed.map((control) => (
            <div key={control.name} className={`grid ${propertyRow}`}>
              <dt className={propertyName}>
                {labelOf(control)}
                {canEdit && " (archiviert)"}
                {control.description && (
                  <FieldDescription
                    name={control.label}
                    text={control.description}
                  />
                )}
              </dt>
              <dd className="min-w-0 wrap-anywhere whitespace-pre-wrap">
                <ValueText
                  control={control}
                  values={values}
                  statuses={statuses}
                  late={late}
                />
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
