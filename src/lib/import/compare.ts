import { checkFieldValue, hasOptions, type FieldValues } from "@/lib/fields";
import type { Priority, TaskDate } from "@/lib/tasks/rules";
import type { ImportedTask } from "./format";
import type { CheckedLinks, Reference } from "./links";
import { keyOf, type MappingEntry, type Targets } from "./mapping";
import type { MappingKind, UNMAPPED_REASONS } from "./rules";

/**
 * What an imported task is in Qatlas One and how it differs from the task that is there. What the
 * source does not mention is never a difference. Without database access.
 */

/** What the preview reads of a task. */
export type CurrentTask = {
  id: string;
  title: string;
  description: string;
  status: string;
  type: string | null;
  priority: Priority;
  milestone: boolean;
  labels: string[];
  assignee: string | null;
  planned: TaskDate | null;
  deadline: TaskDate | null;
  customFields: FieldValues;
  parent: { id: string } | null;
  hiddenParent: boolean;
  blockedBy: { id: string }[];
};
/** field as in the history of a task: a property or customFields.<field id>. */
export type Difference = {
  field: string;
  oldValue: unknown;
  newValue: unknown;
};
export type UnmappedValue = {
  field: string;
  /** Name of the custom field in the source. */
  name: string | null;
  /** As the source calls it. */
  value: unknown;
  reason: (typeof UNMAPPED_REASONS)[number];
  message: string | null;
};

/** What the tasks of one import are mapped with. */
export function mappingContext(entries: readonly MappingEntry[], to: Targets) {
  const ids = new Map(entries.map((entry) => [keyOf(entry), entry.target]));
  return {
    target: (kind: MappingKind, source: string, field: string | null = null) =>
      ids.get(keyOf({ kind, field, source })) ?? null,
    fields: new Map(to.field.map((field) => [field.id, field])),
    accountIds: new Set(to.person.map(({ id }) => id)),
  };
}
export type MappingContext = ReturnType<typeof mappingContext>;

export const isBlank = (value: unknown) =>
  value === null ||
  (typeof value === "string" && value.trim() === "") ||
  (Array.isArray(value) && value.length === 0);

/** The values of the task in Qatlas One by field, and each one that has no counterpart there. */
export function mapTask(
  task: ImportedTask,
  { target, fields, accountIds }: MappingContext,
): { values: Map<string, unknown>; unmapped: UnmappedValue[] } {
  const values = new Map<string, unknown>();
  const unmapped: UnmappedValue[] = [];
  const lose = (
    field: string,
    value: unknown,
    name: string | null = null,
    message: string | null = null,
  ) =>
    unmapped.push({
      field,
      name,
      value,
      reason: message === null ? "not_mapped" : "invalid_value",
      message,
    });
  const one = (
    field: string,
    kind: MappingKind,
    source: string | null | undefined,
  ) => {
    if (source === undefined) return;
    const id = source === null ? null : target(kind, source);
    if (source !== null && id === null) lose(field, source);
    else values.set(field, id);
  };

  values.set("title", task.title);
  for (const field of ["description", "priority", "milestone"] as const) {
    if (task[field] !== undefined) values.set(field, task[field]);
  }
  one("status", "status", task.status);
  one("type", "type", task.type);
  one("assignee", "person", task.assignee);
  if (task.labels) {
    const ids = new Set<string>();
    for (const label of new Set(task.labels)) {
      const id = target("label", label);
      if (id === null) lose("labels", label);
      else ids.add(id);
    }
    values.set("labels", [...ids]);
  }
  for (const field of ["planned", "deadline"] as const) {
    if (task[field] !== undefined) values.set(field, task[field]);
  }

  for (const { name, value } of task.customFields ?? []) {
    const id = target("field", name);
    const field = id === null ? undefined : fields.get(id);
    if (!field) {
      if (!isBlank(value)) lose("customFields", value, name);
      continue;
    }
    const key = `customFields.${field.id}`;
    if (isBlank(value)) {
      values.set(key, null);
      continue;
    }
    let raw: unknown = value;
    if (hasOptions(field.type) || field.type === "person") {
      const several = field.type === "multi_select";
      const named = [value].flat();
      if (
        !named.every((entry) => typeof entry === "string") ||
        (!several && Array.isArray(value))
      ) {
        const what = field.type === "person" ? "a person" : "an option";
        lose(
          "customFields",
          value,
          name,
          several
            ? "Expected a list of names of options."
            : `Expected the name of ${what}.`,
        );
        continue;
      }
      const ids: string[] = [];
      for (const entry of new Set(named)) {
        const source = entry.trim();
        const found =
          field.type === "person"
            ? target("person", source)
            : target("option", source, name);
        if (found === null) lose("customFields", entry, name);
        else ids.push(found);
      }
      if (!several && ids.length === 0) continue;
      raw = several ? ids : ids[0];
    }
    const checked = checkFieldValue(field.type, raw, {
      optionIds: new Set(field.options.map((option) => option.id)),
      accountIds,
    });
    if (checked.ok) values.set(key, checked.value);
    else lose("customFields", value, name, checked.message);
  }
  return { values, unmapped };
}

/** Adds what the source says about other tasks. */
export function addLinks(
  { values, unmapped }: ReturnType<typeof mapTask>,
  links: CheckedLinks,
): void {
  if (links.parent !== undefined) values.set("parent", links.parent);
  if (links.blockedBy) values.set("blockedBy", links.blockedBy);
  for (const { field, originId } of links.trashed) {
    unmapped.push({
      field,
      name: null,
      value: originId,
      reason: "trashed",
      message: null,
    });
  }
}

const isReference = (value: unknown): value is Reference =>
  typeof value === "object" && value !== null && "originId" in value;

/** Equal for the same task, whether its id in the source is known or not. */
const keyOfValue = (value: unknown) =>
  JSON.stringify(
    isReference(value) && value.taskId !== null ? value.taskId : value,
  );
const same = (a: unknown, b: unknown) => {
  if (!Array.isArray(a) || !Array.isArray(b)) {
    return keyOfValue(a) === keyOfValue(b);
  }
  // Lists are sets: labels, options and dependencies have no order.
  const known = new Set(b.map(keyOfValue));
  return a.length === b.length && a.every((v) => known.has(keyOfValue(v)));
};

/** What a new task has where the source names nothing. Everything else is null. */
const BLANK: Record<string, unknown> = {
  description: "",
  priority: "none",
  milestone: false,
  labels: [],
  blockedBy: [],
};

/**
 * What the import would change, for a new task (current null) all it would hold. originOf gives the
 * id in the source of a task in Qatlas One.
 */
export function differences(
  values: ReadonlyMap<string, unknown>,
  current: CurrentTask | null,
  originOf: (taskId: string) => string | null,
): Difference[] {
  const refer = ({ id }: { id: string }): Reference => ({
    originId: originOf(id),
    taskId: id,
    hidden: false,
  });
  const before: Record<string, unknown> = current
    ? {
        ...current,
        parent: current.hiddenParent
          ? { originId: null, taskId: null, hidden: true }
          : current.parent && refer(current.parent),
        blockedBy: current.blockedBy.map(refer),
      }
    : BLANK;
  const old = (field: string) =>
    (field.startsWith("customFields.")
      ? current?.customFields[field.slice("customFields.".length)]
      : before[field]) ?? null;
  return [...values]
    .filter(([field, value]) => !same(old(field), value))
    .map(([field, newValue]) => ({
      field,
      oldValue: current ? old(field) : null,
      newValue,
    }));
}
