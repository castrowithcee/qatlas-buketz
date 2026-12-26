import {
  FIRST_FIELD_TYPES,
  type BaseFieldLookup,
  type NumberFormat,
} from "@/lib/bases/fields";
import {
  BASE_DESCRIPTION_MAX_LENGTH,
  normalizeBaseDescription,
} from "@/lib/bases/rules";
import {
  ENTRY_NAME_MAX_LENGTH,
  normalizeEntryName,
} from "@/lib/catalogs/rules";
import { hasOptions, isComputed, type BaseFieldType } from "@/lib/fields/value";
import { byName, type Target } from "../mapping";
import { planCalculations, type Calculations } from "./calculations";
import {
  isKnownType,
  keyOf,
  linksInside,
  type BaseStructure,
  type SourceField,
  type SourceOption,
  type SourceTable,
} from "./format";
import type {
  BaseMappingAction,
  BaseMappingKind,
  BaseMappingReason,
  BaseNotice,
} from "./rules";

/**
 * What the tables, fields, options and persons of a source are in a base. A decision goes before
 * everything, then what an earlier import made of the same id, then the one of the same name. Only
 * decisions are stored. Without database access.
 */

/**
 * What the source names, by its id. That of a field counts within its table, that of an option within
 * its field.
 */
export type SourceObject = {
  kind: BaseMappingKind;
  table: string | null;
  field: string | null;
  source: string;
};
export type BaseDecision = SourceObject & {
  action: BaseMappingAction;
  /** Only for existing. */
  target: string | null;
  /** Of a new field, null for the suggested one. */
  type: BaseFieldType | null;
};
export type BaseMappingEntry = BaseDecision & {
  /** As the source calls it. */
  name: string;
  because: BaseMappingReason;
  notices: BaseNotice[];
};

export type TargetOption = Target & { active: boolean };
export type TargetField = Target & {
  type: BaseFieldType;
  required: boolean;
  hasDefault: boolean;
  /** Of a number or a formula. */
  format?: NumberFormat | null;
  /** Of a formula, with the ids of the fields. Not there when the actor may not see it. */
  formula?: string | null;
  /** Of a link alone. tableId only when it leads to entries of a table that the actor sees. */
  link: {
    multiple: boolean;
    tableId: string | null;
    otherSideId: string | null;
  } | null;
  /** Of a lookup, as the actor sees it. */
  lookup?: BaseFieldLookup | null;
  options: TargetOption[];
};
export type TargetTable = Target & { fields: TargetField[] };
/** What an import finds in its base. */
export type BaseTargets = {
  tables: TargetTable[];
  /** Those who see the base. */
  persons: Target[];
  /** What earlier imports from the source made, by originKey. */
  origins: ReadonlyMap<string, string>;
};

export const originKey = (
  kind: "table" | "field" | "option",
  table: string | null,
  field: string | null,
  source: string,
) => keyOf(kind, table ?? "", field ?? "", source);
export const objectKey = ({ kind, table, field, source }: SourceObject) =>
  keyOf(kind, table ?? "", field ?? "", source);

type Assigned = {
  action: BaseMappingAction;
  target: string | null;
  because: BaseMappingReason;
};

/**
 * Gives every source one target, and every target to one source: first where somebody decided, then
 * by origin, then by name. What is left becomes new.
 */
function assign<S extends { id: string; name: string }, T extends Target>(
  sources: readonly S[],
  targets: readonly T[],
  from: {
    decision: (source: S) => BaseDecision | undefined;
    origin: (source: S) => string | undefined;
    /** Whether the target can hold what the source has, and whether it is of the same type. */
    takes: (source: S, target: T) => boolean;
    suits: (source: S, target: T) => boolean;
  },
): Map<S, Assigned> {
  const assigned = new Map<S, Assigned>();
  const free = new Map(targets.map((target) => [target.id, target]));
  const give = (
    source: S,
    id: string | null | undefined,
    because: BaseMappingReason,
    fits: (source: S, target: T) => boolean,
  ) => {
    const target = id ? free.get(id) : undefined;
    if (assigned.has(source) || !target || !fits(source, target)) return;
    free.delete(target.id);
    assigned.set(source, { action: "existing", target: target.id, because });
  };
  for (const source of sources) {
    const decision = from.decision(source);
    if (!decision) continue;
    if (decision.action === "existing") {
      give(source, decision.target, "decision", from.takes);
    } else {
      assigned.set(source, {
        action: decision.action,
        target: null,
        because: "decision",
      });
    }
  }
  for (const source of sources) {
    give(source, from.origin(source), "origin", from.takes);
  }
  const suggest = byName([...free.values()]);
  for (const source of sources) {
    give(source, suggest(source.name), "name", from.suits);
  }
  // In the order of the source, which is that of what the import adds.
  return new Map(
    sources.map((source) => [
      source,
      assigned.get(source) ?? { action: "new", target: null, because: "none" },
    ]),
  );
}

const isText = (type: BaseFieldType) => type === "text" || type === "long_text";

/** The type that a new field gets for the values of the source. */
export function suggestedType(
  field: SourceField,
  /** Whether the import has the contents of files. Without them only their names come. */
  withFiles = false,
): BaseFieldType {
  if (field.formula != null) return field.ownFormula ? "formula" : "text";
  if (!isKnownType(field.type) || (field.type === "file" && !withFiles)) {
    return "text";
  }
  if (field.type === "created_at" || field.type === "updated_at") return "date";
  if (field.type === "created_by" || field.type === "updated_by") return "text";
  if (field.type === "link" && !linksInside(field)) return "text";
  return field.type;
}

/** Whether a field of the type can hold values of the source, some of them at least. */
export function canHold(
  field: SourceField,
  type: BaseFieldType,
  withFiles = false,
): boolean {
  if (type === "link") return linksInside(field);
  if (type === "lookup") return field.type === "lookup" && !field.formula;
  if (type === "file") {
    return withFiles && field.type === "file" && !field.formula;
  }
  if (type === "formula") return !!field.ownFormula && field.formula != null;
  if (type === "button") return field.type === "button";
  // Nothing is written there, both fill themselves.
  if (isComputed(type)) return type === field.type;
  if (linksInside(field)) return false;
  if (isText(type)) return true;
  const own = suggestedType(field);
  if (hasOptions(type)) return hasOptions(own);
  if (type === "person") return own === "person";
  return (
    own === type || isText(own) || own === "lookup" || field.formula != null
  );
}

/** Notices about a field that follow from the source and the type it gets. */
function noticesOf(field: SourceField, type: BaseFieldType): BaseNotice[] {
  const notices: BaseNotice[] = [];
  if (field.formula != null || field.ownFormula) {
    if (type !== "formula") notices.push("formula");
  } else if (!isKnownType(field.type)) notices.push("unknown_type");
  else if (field.type === "file" && type !== "file") notices.push("files");
  else if (field.type === "link" && !linksInside(field)) {
    notices.push("outside_link");
  } else if (field.type === "lookup" && type !== "lookup") {
    notices.push("lookup_as_text");
  } else if (isComputed(field.type as BaseFieldType) && !isComputed(type)) {
    notices.push("computed_type");
  }
  return notices;
}

/** What a new table, field or option is called and how it is described, with what else would be lost. */
export function newTexts(
  source: Pick<SourceTable, "name" | "description"> | SourceField,
  /** The one that the field does not calculate itself. */
  formula = "formula" in source ? source.formula : null,
): {
  name: string;
  description: string;
  isShortened: boolean;
} {
  const clean = source.name.replace(/[\p{Cc}\s]+/gu, " ").trim();
  const name =
    clean.slice(0, ENTRY_NAME_MAX_LENGTH).trim().toWellFormed() || "Ohne Namen";
  const hints: string[] = [];
  if ("type" in source) {
    if (formula != null) {
      hints.push(`Formel in der Quelle: ${formula.trim()}`);
    }
    if (source.formula == null && !isKnownType(source.type)) {
      hints.push(`Typ in der Quelle: ${source.sourceType ?? source.type}`);
    }
  }
  const own = source.description?.trim() ?? "";
  const whole = [own, ...hints].filter((part) => part !== "").join("\n\n");
  const fits = normalizeBaseDescription(whole);
  return {
    name,
    description:
      fits ??
      `${whole.slice(0, BASE_DESCRIPTION_MAX_LENGTH - 1).toWellFormed()}…`,
    isShortened: name !== clean || fits === null,
  };
}

/** A field with what it gets, for the comparison and for whoever creates it. */
export type FieldPlan = {
  source: SourceField;
  entry: BaseMappingEntry;
  /** That of the target, or of the new field. */
  type: BaseFieldType;
  /** Null for a new one. */
  target: TargetField | null;
  /** For the description of a new one, null when it calculates that itself. As people read it. */
  formula: string | null;
  options: Map<string, { source: SourceOption; entry: BaseMappingEntry }>;
};
export type TablePlan = {
  source: SourceTable;
  entry: BaseMappingEntry;
  target: TargetTable | null;
  /** By their id in the source, in its order. */
  fields: Map<string, FieldPlan>;
  /**
   * Of a new table the field that names its entries, which has to stand in front. Null when none of
   * the source can: then the table gets one of its own.
   */
  nameField: string | null;
};
export type BasePlan = {
  tables: Map<string, TablePlan>;
  /** The account of every person of the source that has one. */
  persons: Map<string, string>;
  calculations: Calculations;
  /** Everything in the order of tables, fields and options, then the persons. */
  entries: BaseMappingEntry[];
};

const isLeftOut = (plan: { entry: BaseMappingEntry } | undefined) =>
  !plan || plan.entry.action === "skip";

/** Whether the contents of files come with the source. */
export const bringsFiles = ({ folders }: Pick<BaseStructure, "folders">) =>
  folders !== undefined;

export function resolveBaseMapping(
  structure: Pick<BaseStructure, "tables" | "persons" | "folders">,
  decisions: readonly BaseDecision[],
  to: BaseTargets,
): BasePlan {
  const decided = new Map(decisions.map((one) => [objectKey(one), one]));
  const entryOf = (
    object: SourceObject,
    name: string,
    assigned: Assigned,
  ): BaseMappingEntry => ({
    ...object,
    ...assigned,
    name,
    type: null,
    notices: [],
  });
  const tables = new Map<string, TablePlan>();
  const tableObject = (source: string): SourceObject => ({
    kind: "table",
    table: null,
    field: null,
    source,
  });
  const always = () => true;
  const assignedTables = assign(structure.tables, to.tables, {
    decision: ({ id }) => decided.get(objectKey(tableObject(id))),
    origin: ({ id }) => to.origins.get(originKey("table", null, null, id)),
    takes: always,
    suits: always,
  });
  for (const [source, assigned] of assignedTables) {
    const entry = entryOf(tableObject(source.id), source.name, assigned);
    if (assigned.action === "new" && newTexts(source).isShortened) {
      entry.notices.push("text_shortened");
    }
    tables.set(source.id, {
      source,
      entry,
      target: to.tables.find(({ id }) => id === assigned.target) ?? null,
      fields: new Map(),
      nameField: null,
    });
  }

  const withFiles = bringsFiles(structure);
  for (const table of tables.values()) {
    planFields(table, tables, decided, to, withFiles);
  }
  // Both again, because each may lead to a field of a table that comes later.
  for (const table of tables.values()) pairOtherSides(table, tables);
  for (const table of tables.values()) checkLeads(table, tables);
  const calculations = settleCalculations(tables);

  const entries: BaseMappingEntry[] = [];
  for (const table of tables.values()) {
    if (table.entry.action === "new") {
      const first = [...table.fields.values()].find(
        ({ entry, type }) =>
          entry.action === "new" && FIRST_FIELD_TYPES.includes(type),
      );
      table.nameField = first?.source.id ?? null;
      if (!first) table.entry.notices.push("name_field_added");
    }
    entries.push(table.entry);
    for (const field of table.fields.values()) {
      planOptions(table, field, decided, to);
      if (
        field.entry.action === "new" &&
        newTexts(field.source, field.formula).isShortened
      ) {
        field.entry.notices.push("text_shortened");
      }
      entries.push(field.entry);
      for (const { entry } of field.options.values()) entries.push(entry);
    }
  }

  const persons = new Map<string, string>();
  const accounts = new Set(to.persons.map(({ id }) => id));
  const suggest = byName(to.persons);
  for (const { id, name } of structure.persons) {
    const object: SourceObject = {
      kind: "person",
      table: null,
      field: null,
      source: id,
    };
    const decision = decided.get(objectKey(object));
    const chosen =
      decision?.action === "skip" ||
      (decision?.action === "existing" && accounts.has(decision.target ?? ""));
    const target = chosen ? decision!.target : suggest(name);
    entries.push(
      entryOf(object, name, {
        action: target ? "existing" : "skip",
        target,
        because: chosen ? "decision" : target ? "name" : "none",
      }),
    );
    if (target) persons.set(id, target);
  }
  return { tables, persons, calculations, entries };
}

/** What cannot be calculated here comes as text, with the results of the source. */
function settleCalculations(tables: ReadonlyMap<string, TablePlan>) {
  const { calculations, lost } = planCalculations(tables);
  for (const field of lost) {
    if (field.entry.action !== "new") continue;
    field.type = field.entry.type = "text";
    field.entry.notices = noticesOf(field.source, "text");
  }
  for (const { fields } of tables.values()) {
    for (const field of fields.values()) {
      const { source, type, target, entry } = field;
      if (source.formula == null || entry.action === "skip") continue;
      if (type !== "formula") {
        field.formula = source.ownFormula
          ? calculations.show(field)
          : source.formula;
      } else if (target) {
        const own = calculations.translate(
          field,
          (read) => read.target?.id ?? null,
        );
        if (own === null || own !== target.formula) {
          entry.notices.push("formula_changed");
        }
      }
    }
  }
  return calculations;
}

function planFields(
  table: TablePlan,
  tables: ReadonlyMap<string, TablePlan>,
  decided: ReadonlyMap<string, BaseDecision>,
  to: BaseTargets,
  withFiles: boolean,
): void {
  const { source, entry, target } = table;
  const objectOf = (id: string): SourceObject => ({
    kind: "field",
    table: source.id,
    field: null,
    source: id,
  });
  const originOf = (id: string) =>
    to.origins.get(originKey("field", source.id, null, id));
  const takes = (field: SourceField, candidate: TargetField) =>
    // One that an archive made keeps its files, also when the names come alone the next time.
    canHold(
      field,
      candidate.type,
      withFiles || candidate.id === originOf(field.id),
    ) &&
    // A link leads to the same table as in the source, or nowhere.
    (candidate.type !== "link" ||
      (candidate.link?.tableId != null &&
        candidate.link.tableId ===
          tables.get(field.link?.table ?? "")?.target?.id));
  const assigned = assign(source.fields, target?.fields ?? [], {
    decision: ({ id }) => decided.get(objectKey(objectOf(id))),
    origin: ({ id }) => originOf(id),
    takes,
    suits: (field, candidate) => {
      const own = suggestedType(field, withFiles);
      return (
        takes(field, candidate) &&
        (own === candidate.type ||
          field.type === candidate.type ||
          (isText(own) && isText(candidate.type)))
      );
    },
  });
  for (const [field, how] of assigned) {
    const isOut = entry.action === "skip";
    const decision = decided.get(objectKey(objectOf(field.id)));
    const chosen =
      decision?.type && isCreatable(field, decision.type, withFiles)
        ? decision.type
        : null;
    const found =
      target?.fields.find((candidate) => candidate.id === how.target) ?? null;
    const type = found?.type ?? chosen ?? suggestedType(field, withFiles);
    const planned: BaseMappingEntry = {
      ...objectOf(field.id),
      ...(isOut
        ? { action: "skip" as const, target: null, because: "none" as const }
        : how),
      name: field.name,
      type: !isOut && how.action === "new" ? type : null,
      notices: isOut || how.action === "skip" ? [] : noticesOf(field, type),
    };
    table.fields.set(field.id, {
      source: field,
      entry: planned,
      type,
      formula: null,
      target: isOut ? null : found,
      options: new Map(),
    });
  }
}

/** Whether a new field can get the type. */
export const isCreatable = (
  field: SourceField,
  type: BaseFieldType,
  withFiles: boolean,
) =>
  (!isComputed(type) || type === "lookup" || type === "formula") &&
  canHold(field, type, withFiles);

/** Both sides of a link belong together: the other side of a field that is there is there as well. */
function pairOtherSides(
  table: TablePlan,
  tables: ReadonlyMap<string, TablePlan>,
): void {
  for (const { source, entry, target } of table.fields.values()) {
    if (!linksInside(source) || source.link.otherSide == null) continue;
    const otherTable = tables.get(source.link.table);
    const other = otherTable?.fields.get(source.link.otherSide);
    if (!other || isLeftOut(other) || entry.action === "skip") continue;
    const otherId = target?.link?.otherSideId;
    if (target && otherId && other.entry.action === "new") {
      const found = otherTable!.target?.fields.find(({ id }) => id === otherId);
      const isTaken = [...otherTable!.fields.values()].some(
        (field) => field.target?.id === otherId,
      );
      if (found && !isTaken && other.entry.because !== "decision") {
        other.target = found;
        other.entry.action = "existing";
        other.entry.target = found.id;
        other.entry.because = "other_side";
        other.entry.type = null;
      }
    }
  }
}

/** What a field of a table that is left out would lead to does not come either. */
function checkLeads(
  table: TablePlan,
  tables: ReadonlyMap<string, TablePlan>,
): void {
  const leaveOut = ({ entry }: FieldPlan) => {
    entry.action = "skip";
    entry.type = null;
    entry.notices = ["target_left_out"];
  };
  const { fields } = table;
  for (const field of fields.values()) {
    const { source, entry } = field;
    if (entry.action === "skip" || !linksInside(source)) continue;
    const to = tables.get(source.link.table);
    if (field.type === "link" && isLeftOut(to)) {
      leaveOut(field);
      continue;
    }
    const other = to?.fields.get(source.link.otherSide ?? "");
    // The base adds both sides together or none, so two of which one is there stay apart.
    if (
      other &&
      other.entry.action !== "skip" &&
      (field.target === null
        ? other.target !== null
        : (field.target.link?.otherSideId ?? null) !== other.target?.id)
    ) {
      entry.notices.push("other_side_apart");
    }
  }
}

function planOptions(
  table: TablePlan,
  field: FieldPlan,
  decided: ReadonlyMap<string, BaseDecision>,
  to: BaseTargets,
): void {
  if (field.entry.action === "skip" || !hasOptions(field.type)) return;
  const found = field.target?.options ?? [];
  const byId = new Map(found.map((option) => [option.id, option]));
  const suggest = byName(found.filter(({ active }) => active));
  for (const option of field.source.options ?? []) {
    const object: SourceObject = {
      kind: "option",
      table: table.source.id,
      field: field.source.id,
      source: option.id,
    };
    const decision = decided.get(objectKey(object));
    // Several options of the source can become one. An inactive one stays the target: somebody took it
    // out of use, so it must not come back as a new one.
    const pick = (): Assigned => {
      if (decision && decision.action !== "existing") {
        return { action: decision.action, target: null, because: "decision" };
      }
      if (decision && byId.has(decision.target ?? "")) {
        return {
          action: "existing",
          target: decision.target,
          because: "decision",
        };
      }
      const origin = to.origins.get(
        originKey("option", table.source.id, field.source.id, option.id),
      );
      if (origin && byId.has(origin)) {
        return { action: "existing", target: origin, because: "origin" };
      }
      const named = suggest(option.name);
      return named
        ? { action: "existing", target: named, because: "name" }
        : { action: "new", target: null, because: "none" };
    };
    field.options.set(option.id, {
      source: option,
      entry: {
        ...object,
        ...pick(),
        name: option.name,
        type: null,
        notices:
          normalizeEntryName(option.name) === null ? ["text_shortened"] : [],
      },
    });
  }
}

export type InvalidBaseMapping = {
  status: "invalid";
  field: string;
  message: string;
};
const TARGET_MESSAGE: Record<BaseMappingKind, string> = {
  table: "Not a table of the base, or another table is mapped to it already.",
  field:
    "Not a field of the table that this one is mapped to, one that cannot hold its values, or another field is mapped to it already.",
  option: "Not an active option of the field that this one is mapped to.",
  person: "Not an account that sees the base.",
};

/**
 * The decisions after the change. Messages must not repeat what the source holds, because refusals
 * are stored.
 */
export function changeBaseDecisions(
  structure: Pick<BaseStructure, "tables" | "persons" | "folders">,
  current: readonly BaseDecision[],
  change: readonly BaseDecision[],
  to: BaseTargets,
): { status: "ok"; decisions: BaseDecision[] } | InvalidBaseMapping {
  const invalid = (
    index: number,
    property: string,
    message: string,
  ): InvalidBaseMapping => ({
    status: "invalid",
    field: `entries.${index}.${property}`,
    message,
  });
  const decisions = new Map(current.map((one) => [objectKey(one), one]));
  const changed = new Set<string>();
  for (const [index, one] of change.entries()) {
    const key = objectKey(one);
    if (changed.has(key)) return invalid(index, "source", "It is there twice.");
    changed.add(key);
    if ((one.action === "existing") !== (one.target !== null)) {
      return invalid(index, "target", "existing needs a target, and only it.");
    }
    if (one.type !== null && (one.kind !== "field" || one.action !== "new")) {
      return invalid(index, "type", "Only a new field has a type.");
    }
    if (one.kind === "person" && one.action === "new") {
      return invalid(index, "action", "An import adds no account.");
    }
    decisions.delete(key);
    decisions.set(key, one);
  }
  // Of two that name the same target the one decided last counts.
  const targets = new Set(
    change.flatMap(({ kind, table, field, target }) =>
      target === null ? [] : keyOf(kind, table ?? "", field ?? "", target),
    ),
  );
  for (const [key, { kind, table, field, target }] of decisions) {
    if (
      !changed.has(key) &&
      (kind === "table" || kind === "field") &&
      target !== null &&
      targets.has(keyOf(kind, table ?? "", field ?? "", target))
    ) {
      decisions.delete(key);
    }
  }
  const after = new Map(
    resolveBaseMapping(structure, [...decisions.values()], to).entries.map(
      (entry) => [objectKey(entry), entry],
    ),
  );
  const tables = new Map(structure.tables.map((table) => [table.id, table]));
  const inactive = new Set(
    to.tables
      .flatMap(({ fields }) => fields.flatMap(({ options }) => options))
      .flatMap(({ id, active }) => (active ? [] : id)),
  );
  for (const [index, one] of change.entries()) {
    const found = after.get(objectKey(one));
    if (!found) {
      return invalid(
        index,
        "source",
        one.kind === "option"
          ? "The import has no such option, or its field does not become one with options."
          : "The import has no such object.",
      );
    }
    if (one.type !== null) {
      const source = tables
        .get(one.table!)!
        .fields.find(({ id }) => id === one.source)!;
      if (!isCreatable(source, one.type, bringsFiles(structure))) {
        return invalid(
          index,
          "type",
          "A field of this type cannot hold the values of the source.",
        );
      }
    }
    if (
      one.action === "existing" &&
      (found.target !== one.target || inactive.has(one.target!))
    ) {
      return invalid(index, "target", TARGET_MESSAGE[one.kind]);
    }
  }
  return { status: "ok", decisions: [...decisions.values()] };
}
