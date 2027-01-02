import { readFieldValue } from "@/app/_ui/field-value";
import { pickedName } from "@/app/_ui/picked-people";
import type { ValueChoice } from "@/app/_ui/value-options";
import type { FieldType, FieldValue } from "@/lib/fields/value";
import type { PeopleAt, PeopleScope } from "@/lib/people/rules";
import {
  agentLabel,
  type OfferedAgent,
  type TaskAgent,
} from "@/lib/tasks/agent";
import {
  DESCRIPTION_MAX_LENGTH,
  PRIORITIES,
  TITLE_MAX_LENGTH,
  type Priority,
  type TaskDate,
} from "@/lib/tasks/rules";
import { dayOf, isOver } from "@/lib/tasks/calendar-days";
import { fromLocalTime, toLocalTime } from "@/lib/tasks/local-time";
import { entriesFor, type ListIds } from "./task-lists";

/** What the inputs of a task show, what they send and how that becomes a change of the task. */

export const DEFAULT_TIME_ZONE = "Europe/Berlin";

/** Texts of the inputs by name. An empty input has no text, several choices have several. */
export type Values = Record<string, string[]>;

export type Choice = ValueChoice;
/** An agent as the views and the inputs know it; `name` also says whose it is. */
export type AgentEntry = ValueChoice & {
  agent: string;
  person: string;
  /** Of an agent of the workspace, which belongs to no person. */
  workspace?: true;
  selectable: boolean;
  connected?: boolean;
};

export const agentEntry = (
  agent: TaskAgent & Partial<Pick<OfferedAgent, "selectable" | "connected">>,
): AgentEntry => ({
  id: agent.id,
  name: agentLabel(agent),
  agent: agent.name,
  person: agent.account.name,
  ...(agent.workspace && { workspace: true }),
  selectable: agent.selectable ?? false,
  connected: agent.connected,
});

export type Control = {
  name: string;
  label: string;
  kind: "line" | "text" | "number" | "day" | "moment" | "choice" | "choices";
  choices?: Choice[];
  /** Of a person: from whom to choose. The choices are then only those whose names are known. */
  people?: PeopleScope;
  /** Of the control of the agent, the same as its choices. */
  agents?: AgentEntry[];
  /** A choice without an empty entry, a line that must be filled. */
  required?: boolean;
  maxLength?: number;
  /** Shown, but no longer changed. */
  archived?: boolean;
  /** Of a custom field that has one. */
  description?: string;
  /** The custom field behind the control. `own`: of a project, not of the workspace. */
  field?: { id: string; type: FieldType; own?: boolean };
  /** Says that the task needs the field to get done. */
  duty?: string;
  /** Required and empty. */
  missing?: boolean;
  /** Of a custom field: shown at a task also while empty. */
  alwaysShown?: boolean;
};

/** Marks the controls of the required fields of a task. */
export function withDuties(
  controls: Control[],
  required: { id: string; projects: unknown[]; hiddenProject: boolean }[],
  missing: { id: string }[],
): Control[] {
  return controls.map((control) => {
    const field = required.find(({ id }) => id === control.field?.id);
    if (!field) return control;
    return {
      ...control,
      duty:
        field.hiddenProject && field.projects.length === 0
          ? "Pflicht in einem weiteren Projekt"
          : "Pflicht",
      missing: missing.some(({ id }) => id === field.id),
    };
  });
}

/** The label with what the task needs, so that screen readers hear it with the input. */
export const labelOf = ({ label, duty }: Control) =>
  duty ? `${label} (${duty})` : label;

export const PRIORITY_LABELS: Record<Priority, string> = {
  none: "Keine",
  low: "Niedrig",
  medium: "Mittel",
  high: "Hoch",
  urgent: "Dringend",
};

/** Its look, as a value and in a choice. */
export const PRIORITY_TONES = {
  none: "neutral",
  low: "neutral",
  medium: "neutral",
  high: "notice",
  urgent: "negative",
} as const satisfies Record<Priority, string>;

export const PRIORITY_CHOICES: Choice[] = PRIORITIES.map((id) => ({
  id,
  name: PRIORITY_LABELS[id],
  tone: PRIORITY_TONES[id],
}));

type Entry = {
  id: string;
  name: string;
  active: boolean;
  category?: string | null;
  color?: string | null;
  icon?: string | null;
  listId?: string;
};
type ShownTask = {
  title: string;
  description: string;
  descriptionRevision?: number;
  status: string;
  type: string | null;
  /** The list of its types; needed while it has none. */
  typeList?: string;
  priority: Priority;
  milestone: boolean;
  labels: string[];
  assignee: string | null;
  agent?: TaskAgent | null;
  planned: TaskDate | null;
  deadline: TaskDate | null;
  customFields: Record<string, FieldValue>;
};
type ShownField = {
  fieldId: string;
  name: string;
  description?: string;
  type: FieldType;
  archived: boolean;
  alwaysShown?: boolean;
  /** Of a project, not of the workspace. */
  own?: boolean;
  defaultValue: FieldValue;
  options: Entry[];
};
export type FormSource = {
  /** Null for a new task. */
  task: ShownTask | null;
  /** Of every list that is known, like the types. */
  statuses: Entry[];
  types: Entry[];
  /** Of a new task: the lists of its project. */
  lists?: ListIds;
  labels: Entry[];
  /** Those whose names are known, at least of whom the task and the defaults of its fields name. */
  people: Choice[];
  /** What tells who can be chosen. */
  peopleAt: PeopleAt;
  agents?: AgentEntry[];
  fields: ShownField[];
};

/** The active entries, and those that are chosen already. */
export function choicesOf(entries: Entry[], chosen: FieldValue): Choice[] {
  const ids = [chosen].flat();
  return entries
    .filter(({ id, active }) => active || ids.includes(id))
    .map(({ id, name, active, category, color, icon, listId }) => ({
      id,
      name: active ? name : `${name} (deaktiviert)`,
      ...(category && { category, active, listId }),
      ...(color && { color }),
      ...(icon && { icon }),
    }));
}

export function controlsOf(source: FormSource): Control[] {
  const { task, people, peopleAt: at } = source;
  const own = entriesFor(source, task);
  const controls: Control[] = [
    {
      name: "title",
      label: "Titel",
      kind: "line",
      required: true,
      maxLength: TITLE_MAX_LENGTH,
    },
    {
      name: "description",
      label: "Beschreibung (Markdown)",
      kind: "text",
      maxLength: DESCRIPTION_MAX_LENGTH,
    },
    {
      name: "status",
      label: "Status",
      kind: "choice",
      required: true,
      choices: choicesOf(own.statuses, task?.status ?? null),
    },
    {
      name: "type",
      label: "Typ",
      kind: "choice",
      choices: choicesOf(own.types, task?.type ?? null),
    },
    {
      name: "priority",
      label: "Priorität",
      kind: "choice",
      required: true,
      choices: PRIORITY_CHOICES,
    },
    {
      name: "milestone",
      label: "Meilenstein",
      kind: "choice",
      required: true,
      choices: [
        { id: "false", name: "Nein" },
        { id: "true", name: "Ja" },
      ],
    },
    {
      name: "labels",
      label: "Etiketten",
      kind: "choices",
      choices: choicesOf(source.labels, task?.labels ?? null),
    },
    {
      name: "assignee",
      label: "Zuständig",
      kind: "choice",
      choices: people,
      people: { kind: "assignees", at },
    },
    ...agentControls(source),
    { name: "planned", label: "Geplant", kind: "moment" },
    { name: "deadline", label: "Deadline", kind: "moment" },
  ];
  for (const field of source.fields) {
    const value = task?.customFields[field.fieldId] ?? null;
    controls.push({
      name: `field.${field.fieldId}`,
      label: field.name,
      archived: field.archived,
      ...(field.description && { description: field.description }),
      ...(field.alwaysShown && { alwaysShown: true }),
      field: {
        id: field.fieldId,
        type: field.type,
        ...(field.own && { own: true }),
      },
      ...fieldControl(field, value),
      ...(field.type === "person" && {
        choices: people,
        people: { kind: "viewers", at },
      }),
    });
  }
  return controls;
}

/** None while there is nothing to choose and nothing entered. */
function agentControls({ task, agents = [] }: FormSource): Control[] {
  const entered = task?.agent;
  const offered = agents.filter(
    ({ id, selectable }) => selectable || id === entered?.id,
  );
  if (entered && !offered.some(({ id }) => id === entered.id)) {
    offered.push(agentEntry(entered));
  }
  return offered.length === 0
    ? []
    : [
        {
          name: "agent",
          label: "Agent",
          kind: "choice",
          choices: offered,
          agents: offered,
        },
      ];
}

function fieldControl(
  field: ShownField,
  value: FieldValue,
): Pick<Control, "kind" | "choices"> {
  switch (field.type) {
    case "text":
      return { kind: "text" };
    case "number":
      return { kind: "number" };
    case "date":
      return { kind: "day" };
    case "checkbox":
      return {
        kind: "choice",
        choices: [
          { id: "true", name: "Ja" },
          { id: "false", name: "Nein" },
        ],
      };
    case "single_select":
      return { kind: "choice", choices: choicesOf(field.options, value) };
    case "multi_select":
      return { kind: "choices", choices: choicesOf(field.options, value) };
    case "person":
      return { kind: "choice" };
  }
}

const texts = (value: FieldValue): string[] =>
  value === null
    ? []
    : [value]
        .flat()
        .map((entry) => String(entry).replace(/\r\n?/g, "\n"))
        .filter((text) => text !== "");

/** The names of the inputs of a control. */
export const inputNames = ({ name, kind }: Control) =>
  kind === "moment" ? [`${name}.date`, `${name}.time`, `${name}.zone`] : [name];

/** The revision of the description that was read. Goes along with it, but is no input. */
export const DESCRIPTION_REVISION = "description.revision";

/** Only the values of this control. */
export const valuesOfControl = (control: Control, values: Values): Values => {
  const revision = values[DESCRIPTION_REVISION];
  return {
    ...Object.fromEntries(
      inputNames(control).map((name) => [name, values[name] ?? []]),
    ),
    ...(control.name === "description" &&
      revision && { [DESCRIPTION_REVISION]: revision }),
  };
};

export function dateValues(name: string, date: TaskDate | null): Values {
  const local =
    date && "at" in date ? toLocalTime(date.at, date.timeZone) : null;
  return {
    [`${name}.date`]: texts(
      local?.date ?? (date && "date" in date ? date.date : null),
    ),
    [`${name}.time`]: texts(local?.time ?? null),
    [`${name}.zone`]: [
      date && "at" in date ? date.timeZone : DEFAULT_TIME_ZONE,
    ],
  };
}

/** A description as its input shows it, with the revision if that is known. */
export const descriptionValues = ({
  description,
  descriptionRevision,
}: Pick<ShownTask, "description" | "descriptionRevision">): Values => ({
  description: texts(description),
  ...(descriptionRevision !== undefined && {
    [DESCRIPTION_REVISION]: [String(descriptionRevision)],
  }),
});

/** What the form shows before anything is entered. */
export function valuesOf(source: FormSource, controls: Control[]): Values {
  const { task } = source;
  const first = entriesFor(source, task).statuses.find(
    ({ active, category }) => active && category === "open",
  );
  const values: Values = {
    title: texts(task?.title ?? null),
    description: [],
    ...(task && descriptionValues(task)),
    status: texts(task?.status ?? first?.id ?? null),
    type: texts(task?.type ?? null),
    priority: [task?.priority ?? "none"],
    milestone: [String(task?.milestone ?? false)],
    labels: task?.labels ?? [],
    assignee: texts(task?.assignee ?? null),
    agent: texts(task?.agent?.id ?? null),
    ...dateValues("planned", task?.planned ?? null),
    ...dateValues("deadline", task?.deadline ?? null),
  };
  for (const field of source.fields) {
    const name = `field.${field.fieldId}`;
    if (task) {
      values[name] = texts(task.customFields[field.fieldId] ?? null);
      continue;
    }
    const preset = field.archived ? [] : texts(field.defaultValue);
    const choices = controls.find((control) => control.name === name)?.choices;
    // Like the server, which skips a default that can no longer be chosen.
    values[name] =
      !choices || preset.every((id) => choices.some((c) => c.id === id))
        ? preset
        : [];
  }
  return values;
}

/** What was sent for the controls that can be changed. */
export function readValues(form: FormData, controls: Control[]): Values {
  const values: Values = {};
  for (const control of controls) {
    if (control.archived) continue;
    for (const name of inputNames(control)) {
      values[name] = form
        .getAll(name)
        .flatMap((entry) => (typeof entry === "string" ? texts(entry) : []));
    }
  }
  return values;
}

/** The values the inputs were filled with, as the form sends them back. */
export function readBase(form: FormData): Values {
  try {
    const base: unknown = JSON.parse(String(form.get("base")));
    if (base === null || typeof base !== "object") return {};
    return Object.fromEntries(
      Object.entries(base).filter(
        ([, value]) =>
          Array.isArray(value) &&
          value.every((text) => typeof text === "string"),
      ),
    );
  } catch {
    return {};
  }
}

const same = (a: string[] = [], b: string[] = []) =>
  a.length === b.length && a.every((text) => b.includes(text));

/** The controls whose value is another one than that in base. */
export function changedControls(
  controls: Control[],
  values: Values,
  base: Values,
): Control[] {
  return controls.filter((control) => {
    if (control.archived) return false;
    const changed = inputNames(control).filter(
      (name) => !same(values[name], base[name]),
    );
    // The zone means nothing without a time.
    const zone = `${control.name}.zone`;
    return (
      changed.length > 0 &&
      (changed.some((name) => name !== zone) ||
        (values[`${control.name}.time`] ?? []).length > 0)
    );
  });
}

export type FormChange = {
  title?: string;
  description?: string;
  status?: string;
  type?: string | null;
  priority?: Priority;
  milestone?: boolean;
  labels?: string[];
  assignee?: string | null;
  agent?: string | null;
  planned?: TaskDate | null;
  deadline?: TaskDate | null;
  customFields?: Record<string, unknown>;
};

/** The change these controls ask for, or the control that cannot be read. */
export function toChange(
  controls: Control[],
  values: Values,
): { ok: true; change: FormChange } | { ok: false; control: Control } {
  const change: FormChange = {};
  for (const control of controls) {
    const { name, field } = control;
    const all = values[name] ?? [];
    const one = all[0] ?? null;
    if (field) {
      change.customFields = {
        ...change.customFields,
        [field.id]: readFieldValue(field.type, all),
      };
      continue;
    }
    switch (name) {
      case "title":
      case "description":
      case "status":
        change[name] = one ?? "";
        break;
      case "priority":
        change.priority = (one ?? "none") as Priority;
        break;
      case "milestone":
        change.milestone = one === "true";
        break;
      case "type":
      case "assignee":
      case "agent":
        change[name] = one;
        break;
      case "labels":
        change.labels = all;
        break;
      case "planned":
      case "deadline": {
        const date = values[`${name}.date`]?.[0] ?? "";
        const time = values[`${name}.time`]?.[0] ?? "";
        const timeZone = values[`${name}.zone`]?.[0] ?? DEFAULT_TIME_ZONE;
        if (time === "") {
          change[name] = date === "" ? null : { date };
          break;
        }
        const at = fromLocalTime({ date, time }, timeZone);
        if (!at) return { ok: false, control };
        change[name] = { at, timeZone };
      }
    }
  }
  return { ok: true, change };
}

/** The value of a control for reading; null when it is empty. */
export function displayValue(control: Control, values: Values): string | null {
  if (control.kind === "moment") {
    const [date, time, zone] = inputNames(control).map(
      (name) => values[name]?.[0],
    );
    if (!date) return null;
    return time
      ? `${germanDate(date)}, ${time} Uhr (${zone})`
      : germanDate(date);
  }
  const all = values[control.name] ?? [];
  if (all.length === 0) return null;
  if (control.kind === "day") return germanDate(all[0]!);
  if (control.kind === "number") return all[0]!.replace(".", ",");
  return control.choices
    ? all
        .map(
          (id) =>
            control.choices!.find((choice) => choice.id === id)?.name ??
            // Chosen just now, or by somebody else.
            (control.people && pickedName(id)),
        )
        .filter(Boolean)
        .join(", ")
    : all.join(", ");
}

/** Whether there is nothing to show for the control. */
export const isEmpty = (control: Control, values: Values) =>
  displayValue(control, values) === null ||
  (control.name === "priority" && values.priority?.[0] === "none") ||
  (control.name === "milestone" && values.milestone?.[0] === "false");

const germanDate = (date: string) => date.split("-").reverse().join(".");

/**
 * The day of a date in few words, with the year only when it is not the current one. Without
 * `timeZone` it is the one in the time zone of the date.
 */
export function shortDate(
  value: TaskDate,
  now = new Date(),
  timeZone?: string,
): string {
  const day =
    "date" in value
      ? value.date
      : toLocalTime(value.at, timeZone ?? value.timeZone).date;
  return new Intl.DateTimeFormat("de-DE", {
    day: "numeric",
    month: "short",
    year: day.startsWith(`${now.getUTCFullYear()}-`) ? undefined : "numeric",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00Z`));
}

/**
 * The deadline of a task in a view. Overdue as the filter counts it: open and its end is over. With
 * `timeZone` it reads as for somebody there, and an all-day one ends with the day there.
 */
export function deadlineText(
  deadline: TaskDate,
  category: string,
  now = new Date(),
  timeZone?: string,
): { text: string; overdue: boolean } {
  if (timeZone) {
    const overdue = category === "open" && isOver(deadline, timeZone, now);
    const day = germanDate(dayOf(deadline, timeZone));
    return "date" in deadline
      ? { text: day, overdue }
      : {
          text: `${day}, ${toLocalTime(deadline.at, timeZone).time} Uhr`,
          overdue,
        };
  }
  let end: number;
  let text: string;
  if ("date" in deadline) {
    // An all-day deadline ends with its day in UTC.
    end = Date.parse(`${deadline.date}T00:00:00Z`) + 86_400_000;
    text = germanDate(deadline.date);
  } else {
    end = Date.parse(deadline.at);
    const { date, time } = toLocalTime(deadline.at, deadline.timeZone);
    const zone =
      deadline.timeZone === DEFAULT_TIME_ZONE ? "" : ` (${deadline.timeZone})`;
    text = `${germanDate(date)}, ${time} Uhr${zone}`;
  }
  return { text, overdue: category === "open" && end < now.getTime() };
}

/** What adding a task by its title offers besides the title. */
export type QuickAddOptions = {
  /** Missing where nobody can be chosen. */
  assignees?: PeopleScope;
  /** Those whose names are known, at least of whom the presets name. */
  people?: Choice[];
  priorities: Choice[];
  /** Required fields without a default, so they have to be entered right away. */
  required: Control[];
};

export function quickAddOf(
  source: Omit<FormSource, "fields"> & {
    fields: (ShownField & { required: boolean })[];
  },
): QuickAddOptions {
  const controls = controlsOf(source);
  const defaults = valuesOf(source, controls);
  const named = (name: string) =>
    controls.find((control) => control.name === name)!;
  return {
    assignees: named("assignee").people,
    priorities: named("priority").choices!,
    required: controls.filter(
      ({ name, field, archived, choices, people }) =>
        !archived &&
        (defaults[name] ?? []).length === 0 &&
        // Without anything to choose it could never be filled.
        (people || choices?.length !== 0) &&
        source.fields.some(
          ({ fieldId, required }) => required && fieldId === field?.id,
        ),
    ),
  };
}
