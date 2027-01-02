import { notInList } from "@/lib/catalogs/rules";
import { hasOptions, type FieldType } from "@/lib/fields";
import type { ImportedTask } from "./format";
import type { MappingKind } from "./rules";

/**
 * What the values a source names are in Qatlas One. A value goes where somebody decided, and without a
 * decision to the one entry of the same name. Without database access.
 */

/** A value as the source calls it. Options count within their field, which is named likewise. */
export type SourceValue = {
  kind: MappingKind;
  field: string | null;
  source: string;
};
/** target null: the value is left out on purpose. */
export type MappingDecision = SourceValue & { target: string | null };
export type MappingEntry = MappingDecision & {
  /** False when the target only comes from the same name. */
  decided: boolean;
};

export type Target = {
  id: string;
  name: string;
  /** Of a status. */
  category?: string | null;
  color?: string | null;
};
export type TargetField = Target & { type: FieldType; options: Target[] };
/** What can be chosen in the project of the import. */
export type Targets = Record<
  "status" | "type" | "label" | "person",
  Target[]
> & {
  field: TargetField[];
  /** Statuses and types of lists that the project does not use. They cannot be chosen. */
  unlisted?: Target[];
};

export type MappedTask = Pick<
  ImportedTask,
  "status" | "type" | "labels" | "assignee" | "customFields"
>;

// Longer names than the format takes for everything else match nothing in Qatlas One.
const NAME_MAX_LENGTH = 200;

export const keyOf = ({ kind, field, source }: SourceValue) =>
  JSON.stringify([kind, field, source]);

const folded = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

/** Finds the one candidate of the same name. Case only decides between several. */
export function byName(candidates: Target[]): (name: string) => string | null {
  const index = (nameOf: (name: string) => string) => {
    const ids = new Map<string, string | null>();
    for (const { id, name } of candidates) {
      const key = nameOf(name);
      ids.set(key, ids.has(key) ? null : id);
    }
    return ids;
  };
  const exact = index((name) => name);
  const similar = index(folded);
  return (name) => {
    const id = exact.get(name);
    return id !== undefined ? id : (similar.get(folded(name)) ?? null);
  };
}

/** A field takes the values of one field of the source: the decided one, else that of its name. */
function keepOneSource(entries: MappingEntry[], fields: Target[]): void {
  const claims = new Map<string, MappingEntry[]>();
  for (const entry of entries) {
    if (entry.target === null) continue;
    claims.set(entry.target, [...(claims.get(entry.target) ?? []), entry]);
  }
  for (const [target, claiming] of claims) {
    if (claiming.length === 1) continue;
    const name = fields.find(({ id }) => id === target)?.name;
    const kept =
      claiming.find(({ decided }) => decided) ??
      claiming.find(({ source }) => source === name);
    for (const entry of claiming) if (entry !== kept) entry.target = null;
  }
}

/** Everything the tasks name, each value once, in the order of kind, field and name. */
export function resolveMapping(
  tasks: readonly MappedTask[],
  decisions: readonly MappingDecision[],
  targets: Targets,
): MappingEntry[] {
  const decided = new Map(
    decisions.map((decision) => [keyOf(decision), decision.target]),
  );
  const assign = (
    kind: MappingKind,
    sources: Set<string>,
    candidates: Target[],
    field: string | null = null,
  ): MappingEntry[] => {
    const known = new Set(candidates.map(({ id }) => id));
    const suggest = byName(candidates);
    return [...sources].sort().map((source) => {
      const value = { kind, field, source };
      const target = decided.get(keyOf(value));
      return target === undefined
        ? { ...value, target: suggest(source), decided: false }
        : {
            ...value,
            target: target !== null && known.has(target) ? target : null,
            decided: true,
          };
    });
  };

  const names = {
    status: new Set<string>(),
    type: new Set<string>(),
    label: new Set<string>(),
    person: new Set<string>(),
    field: new Set<string>(),
  };
  for (const { status, type, labels, assignee, customFields } of tasks) {
    if (status !== undefined) names.status.add(status);
    if (type) names.type.add(type);
    if (assignee) names.person.add(assignee);
    for (const label of labels ?? []) names.label.add(label);
    for (const { name } of customFields ?? []) names.field.add(name);
  }
  const fields = assign("field", names.field, targets.field);
  keepOneSource(fields, targets.field);

  // Which values are names of options or persons follows from the field they go to.
  const fieldOf = new Map(
    fields.map(({ source, target }) => [
      source,
      targets.field.find(({ id }) => id === target),
    ]),
  );
  const options = new Map<string, Set<string>>();
  for (const { name, value } of tasks.flatMap((t) => t.customFields ?? [])) {
    const field = fieldOf.get(name);
    if (!field) continue;
    let into: Set<string>;
    if (field.type === "person") into = names.person;
    else if (hasOptions(field.type)) {
      into = options.get(name) ?? new Set();
      options.set(name, into);
    } else continue;
    for (const entry of [value].flat()) {
      const source = typeof entry === "string" ? entry.trim() : "";
      if (source !== "" && source.length <= NAME_MAX_LENGTH) into.add(source);
    }
  }
  return [
    ...assign("status", names.status, targets.status),
    ...assign("type", names.type, targets.type),
    ...assign("label", names.label, targets.label),
    ...fields,
    ...[...options.keys()]
      .sort()
      .flatMap((name) =>
        assign("option", options.get(name)!, fieldOf.get(name)!.options, name),
      ),
    ...assign("person", names.person, targets.person),
  ];
}

export type InvalidMapping = {
  status: "invalid";
  field: string;
  message: string;
};

/** The same whether the target is unknown, inactive or hidden from the actor. */
const TARGET_MESSAGE: Record<MappingKind, string> = {
  status: "Not an active status of the workspace.",
  type: "Not an active task type of the workspace.",
  label: "Not an active label of the workspace.",
  field: "Not a field of the tasks in this project, or an archived one.",
  option: "Not an active option of the field this field is mapped to.",
  person: "Not an account that may edit in this project.",
};

/**
 * The decisions after the change. Messages must not repeat what the source holds, because refusals
 * are stored.
 */
export function changeDecisions(
  tasks: readonly MappedTask[],
  current: readonly MappingDecision[],
  change: readonly MappingDecision[],
  targets: Targets,
): { status: "ok"; decisions: MappingDecision[] } | InvalidMapping {
  const invalid = (
    index: number,
    property: string,
    message: string,
  ): InvalidMapping => ({
    status: "invalid",
    field: `entries.${index}.${property}`,
    message,
  });
  const before = new Map(
    resolveMapping(tasks, current, targets).map((e) => [keyOf(e), e.target]),
  );
  // Decisions about options mean nothing for another field.
  const redirected = new Set(
    change
      .filter((e) => e.kind === "field" && before.get(keyOf(e)) !== e.target)
      .map(({ source }) => source),
  );
  const decisions = new Map(
    current
      .filter(({ kind, field }) => kind !== "option" || !redirected.has(field!))
      .map((decision) => [keyOf(decision), decision]),
  );
  const changed = new Set<string>();
  for (const [index, decision] of change.entries()) {
    const key = keyOf(decision);
    if (changed.has(key)) return invalid(index, "source", "It is there twice.");
    changed.add(key);
    decisions.set(key, decision);
  }
  const after = new Map(
    resolveMapping(tasks, [...decisions.values()], targets).map((e) => [
      keyOf(e),
      e.target,
    ]),
  );
  const chosenFields = [...decisions.values()].filter(
    ({ kind, target }) => kind === "field" && target !== null,
  );
  for (const [index, decision] of change.entries()) {
    const { kind, source, target } = decision;
    const key = keyOf(decision);
    if (!after.has(key)) {
      return invalid(
        index,
        "source",
        kind === "option"
          ? "The import has no such value in this field, or the field is not mapped to one with options."
          : "The import has no such value.",
      );
    }
    if (target === null) continue;
    if (
      kind === "field" &&
      chosenFields.some((e) => e.target === target && e.source !== source)
    ) {
      return invalid(index, "target", "Another field is mapped to it already.");
    }
    if (after.get(key) !== target) {
      const isUnlisted =
        (kind === "status" || kind === "type") &&
        targets.unlisted?.some(({ id }) => id === target);
      return invalid(
        index,
        "target",
        isUnlisted ? notInList(kind, targets[kind]) : TARGET_MESSAGE[kind],
      );
    }
  }
  return { status: "ok", decisions: [...decisions.values()] };
}
