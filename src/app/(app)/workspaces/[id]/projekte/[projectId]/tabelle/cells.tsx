import { Fragment } from "react";
import { namedChoices } from "@/app/_ui/named-choices";
import { ChosenChips } from "@/app/_ui/page-choice";
import { hasOptions } from "@/lib/fields/value";
import { Avatar } from "@/app/_ui/actor";
import { formatFieldValue } from "@/app/_ui/field-value";
import { Icon } from "@/app/_ui/icons";
import { Status } from "@/app/_ui/status";
import { InlineSign } from "@/app/_ui/symbol";
import type { Task } from "@/lib/tasks";
import { agentLabel } from "@/lib/tasks/agent";
import type { ListTask } from "../aufgaben/list-data";
import { ProjectNames, statusOf } from "../aufgaben/task-facts";
import {
  choicesOf,
  deadlineText,
  PRIORITY_LABELS,
  shortDate,
} from "../aufgaben/values";
import type { ViewSource } from "../aufgaben/view-options";

/** What the cells of the table show of a task. */

export type TableTask = ListTask &
  Pick<Task, "type" | "planned" | "customFields"> & {
    /** Those that do not count for the task; read on the page of one project. */
    hiddenFields?: string[];
  };

type Shown = { task: TableTask; source: ViewSource };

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

export function PersonName({ id, name }: { id: string; name: string }) {
  return (
    <span className="flex max-w-full items-center gap-2">
      <Avatar name={name} id={id} />
      <span className="min-w-0 break-words">{name}</span>
    </span>
  );
}

const fieldOfColumn = (column: string, { fields }: ViewSource) =>
  fields.find(({ fieldId }) => column === `feld.${fieldId}`);

/** The value of a task in a column in words; null when it has none. */
function textOf(column: string, { task, source }: Shown): string | null {
  const named = (list: { id: string; name: string }[], ids: string[]) =>
    list.flatMap(({ id, name }) => (ids.includes(id) ? [name] : [])).join(", ");
  switch (column) {
    case "projekt":
      return task.projects?.map(({ name }) => name).join(", ") || null;
    case "status":
      return statusOf(task, source).name;
    case "zustaendig":
      return task.assignee
        ? named(source.people, [task.assignee]) || "Unbekannt"
        : null;
    case "agent":
      return task.agent ? agentLabel(task.agent) : null;
    case "prioritaet":
      return task.priority === "none" ? null : PRIORITY_LABELS[task.priority];
    case "typ":
      return (task.type && named(source.types, [task.type])) || null;
    case "etikett":
      return named(source.labels, task.labels) || null;
    case "termin":
      // Only a deadline can be overdue.
      return task.planned && deadlineText(task.planned, "done").text;
    case "deadline":
      return (
        task.deadline && deadlineText(task.deadline, task.statusCategory).text
      );
  }
  const field = fieldOfColumn(column, source);
  if (!field) return null;
  const value = task.customFields[field.fieldId] ?? null;
  return (
    formatFieldValue(
      field.type,
      value,
      field.type === "person" ? source.people : choicesOf(field.options, value),
    ) || null
  );
}

const isOverdue = ({ deadline, statusCategory }: TableTask) =>
  deadline !== null && deadlineText(deadline, statusCategory).overdue;

/** The content of one cell. */
export function Cell({ column, ...shown }: Shown & { column: string }) {
  const { task, source } = shown;
  const text = textOf(column, shown);
  if (text === null) return <Empty />;
  if (column === "status") return <Status {...statusOf(task, source)} />;
  const field = fieldOfColumn(column, source);
  if (field && hasOptions(field.type)) {
    const value = task.customFields[field.fieldId];
    return (
      <span className="flex flex-wrap gap-1">
        <ChosenChips
          choices={namedChoices(field.options)}
          ids={[value].flat().map(String)}
          none=""
        />
      </span>
    );
  }
  const person =
    column === "zustaendig"
      ? task.assignee
      : field?.type === "person"
        ? String(task.customFields[field.fieldId])
        : null;
  if (person) return <PersonName id={person} name={text} />;
  if (column === "agent") {
    return (
      <span className="flex max-w-full items-center gap-2">
        <Avatar name="" agent />
        <span className="min-w-0 break-words">{text}</span>
      </span>
    );
  }
  if (column === "projekt") return <ProjectNames projects={task.projects!} />;
  if (column === "deadline" && isOverdue(task)) {
    return (
      <span
        data-tip={`${text}, überfällig`}
        className="text-negative inline-flex items-center gap-1"
      >
        <Icon name="clock" className="size-3.5 shrink-0" />
        <span>
          {text}
          <span className="sr-only">, überfällig</span>
        </span>
      </span>
    );
  }
  return field?.type === "text" ? (
    <span className="line-clamp-4 whitespace-pre-wrap">{text}</span>
  ) : (
    text
  );
}

/** What a phone shows below the name instead of the columns: those that have a value, in short. */
export function Subline({ columns, ...shown }: Shown & { columns: string[] }) {
  const { task, source } = shown;
  const parts = columns.flatMap((column) => {
    const text = textOf(column, shown);
    if (text === null) return [];
    const field = fieldOfColumn(column, source);
    // What does not say by itself what it is brings its name.
    const isBare = ["number", "checkbox", "date"].includes(field?.type ?? "");
    const isLate = column === "deadline" && isOverdue(task);
    return [
      {
        column,
        isLate,
        text: isLate
          ? `${shortDate(task.deadline!)} überfällig`
          : column === "deadline"
            ? shortDate(task.deadline!)
            : column === "termin"
              ? `Termin ${shortDate(task.planned!)}`
              : isBare
                ? `${field!.name}: ${text}`
                : text,
      },
    ];
  });
  if (parts.length === 0) return null;
  return (
    <span className="line-clamp-2">
      {parts.map(({ column, isLate, text }, index) => (
        <Fragment key={column}>
          {index > 0 && (parts[index - 1]!.column === "status" ? " " : ", ")}
          {column === "status" ? (
            <Status {...statusOf(task, source)} />
          ) : column === "projekt" ? (
            task.projects!.map(({ id, name }, at) => (
              <Fragment key={id}>
                {at > 0 && ", "}
                <InlineSign kind="project" id={id} className="size-3.5" />
                {name}
              </Fragment>
            ))
          ) : isLate ? (
            <span className="text-negative">{text}</span>
          ) : (
            text
          )}
        </Fragment>
      ))}
    </span>
  );
}
