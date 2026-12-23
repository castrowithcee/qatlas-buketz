import { formatFieldValue } from "@/app/_ui/field-value";
import { Status } from "@/app/_ui/status";
import type { Task } from "@/lib/tasks";
import type { ListTask } from "../aufgaben/list-data";
import { statusOf } from "../aufgaben/task-facts";
import { choicesOf, deadlineText, PRIORITY_LABELS } from "../aufgaben/values";
import type { ViewSource } from "../aufgaben/view-options";

/** One component per kind of column, each renders the content of its cell. */

export type TableTask = ListTask &
  Pick<Task, "type" | "planned" | "customFields">;

type Props = { task: TableTask; source: ViewSource };
type Field = ViewSource["fields"][number];

/** Set apart from the number 0 and from "Nein". */
export function Empty() {
  return (
    <>
      <span aria-hidden="true" className="text-muted">
        –
      </span>
      <span className="sr-only">Ohne Wert</span>
    </>
  );
}

const personName = (source: ViewSource, id: string) =>
  source.people.find((person) => person.id === id)?.name ?? "Unbekannt";

export function ProjectCell({ task }: Props) {
  return task.projects?.map(({ name }) => name).join(", ") || <Empty />;
}

export function StatusCell({ task, source }: Props) {
  return <Status {...statusOf(task, source)} />;
}

export function AssigneeCell({ task, source }: Props) {
  return task.assignee ? personName(source, task.assignee) : <Empty />;
}

export function PriorityCell({ task }: Props) {
  return task.priority === "none" ? <Empty /> : PRIORITY_LABELS[task.priority];
}

export function TypeCell({ task, source }: Props) {
  return source.types.find(({ id }) => id === task.type)?.name ?? <Empty />;
}

export function LabelsCell({ task, source }: Props) {
  const names = source.labels
    .filter(({ id }) => task.labels.includes(id))
    .map(({ name }) => name);
  return names.length > 0 ? names.join(", ") : <Empty />;
}

export function PlannedCell({ task }: Props) {
  // Only a deadline can be overdue.
  return task.planned ? deadlineText(task.planned, "done").text : <Empty />;
}

export function DeadlineCell({ task }: Props) {
  if (!task.deadline) return <Empty />;
  const { text, overdue } = deadlineText(task.deadline, task.statusCategory);
  return overdue ? (
    <span className="text-negative font-medium">{`${text}, überfällig`}</span>
  ) : (
    text
  );
}

export function FieldCell({ task, source, field }: Props & { field: Field }) {
  const value = task.customFields[field.fieldId] ?? null;
  const text = formatFieldValue(
    field.type,
    value,
    field.type === "person" ? source.people : choicesOf(field.options, value),
  );
  return text || <Empty />;
}

const BUILT_IN = {
  projekt: ProjectCell,
  status: StatusCell,
  zustaendig: AssigneeCell,
  prioritaet: PriorityCell,
  typ: TypeCell,
  etikett: LabelsCell,
  termin: PlannedCell,
  deadline: DeadlineCell,
};

export function Cell({ column, ...props }: Props & { column: string }) {
  const BuiltIn = BUILT_IN[column as keyof typeof BUILT_IN];
  if (BuiltIn) return <BuiltIn {...props} />;
  const field = props.source.fields.find(
    ({ fieldId }) => column === `feld.${fieldId}`,
  );
  return field ? <FieldCell {...props} field={field} /> : null;
}
