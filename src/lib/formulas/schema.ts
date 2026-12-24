import type { BaseField } from "@/lib/bases/fields";
import type { BaseFieldType } from "@/lib/fields/value";
import type { NamePart } from "./lexer";
import { MAX_NAME_PARTS, MAX_PATH_STEPS } from "./limits";
import {
  BOOLEAN,
  DAY,
  MOMENT,
  NUMBER,
  TEXT,
  UNKNOWN,
  withFormat,
  type FormulaType,
  type Type,
} from "./types";
import { fold } from "./values";

/** A field that formulas can use. A field of a base is one as it is. */
export type FormulaField = Pick<
  BaseField,
  "id" | "tableId" | "name" | "format" | "link" | "lookup"
> & {
  type: BaseFieldType | "formula";
  /**
   * Of a formula, null when it is wrong itself or depends on something hidden. Whoever reads it sees the
   * format of the field in place of the calculated one.
   */
  result?: FormulaType | null;
  /** A hidden field gives away neither its name nor its type and is never found by its name. */
  state?: "present" | "hidden" | "deleted";
};

export type FoundField = FormulaField | "missing" | "ambiguous";

/** The fields of all tables that formulas can reach, for any number of formulas. */
export class FormulaSchema {
  private readonly byId = new Map<string, FormulaField>();
  private readonly byName = new Map<string, Map<string, FormulaField[]>>();

  constructor(fields: Iterable<FormulaField>) {
    for (const field of fields) {
      this.byId.set(field.id.toLowerCase(), field);
      if (field.state && field.state !== "present") continue;
      let names = this.byName.get(field.tableId);
      if (!names) this.byName.set(field.tableId, (names = new Map()));
      const name = fold(field.name.trim());
      const same = names.get(name);
      if (same) same.push(field);
      else names.set(name, [field]);
    }
  }

  field(id: string): FormulaField | undefined {
    return this.byId.get(id);
  }

  /** Those that can be seen, in the order they were given. */
  fields(tableId: string): FormulaField[] {
    return [...this.byId.values()].filter(
      (field) =>
        field.tableId === tableId && (field.state ?? "present") === "present",
    );
  }

  names(tableId: string): string[] {
    return [...(this.byName.get(tableId)?.values() ?? [])].flatMap((fields) =>
      fields.map(({ name }) => name),
    );
  }

  /** An exact match goes before one that differs in case. */
  find(tableId: string, name: string): FoundField {
    const wanted = name.trim();
    const same = this.byName.get(tableId)?.get(fold(wanted)) ?? [];
    if (same.length <= 1) return same[0] ?? "missing";
    const exact = same.filter(
      (field) => field.name.trim().normalize("NFC") === wanted.normalize("NFC"),
    );
    return exact.length === 1 ? exact[0]! : "ambiguous";
  }

  /**
   * The fields that names cut at their dots lead to. As many parts as possible make up one name, so
   * that a name with a dot goes before a path. Behind something hidden every id is hidden as well.
   * Otherwise the part that leads nowhere.
   */
  resolve(tableId: string, parts: NamePart[]): FormulaField[] | Unresolved {
    if (parts.length > MAX_NAME_PARTS) {
      const name = nameOf(parts);
      return { problem: "missing", at: 0, tableId, name, through: null };
    }
    let failed: Unresolved | null = null;
    const found = this.follow(
      { tableId, from: 0, through: null },
      parts,
      new Set(),
      (unresolved) => {
        // The furthest one tells most.
        if (!failed || unresolved.at > failed.at) failed = unresolved;
      },
    );
    return found ?? failed!;
  }

  private follow(
    {
      tableId,
      from,
      through,
    }: { tableId: string; from: number; through: FormulaField | null },
    parts: NamePart[],
    tried: Set<string>,
    fail: (unresolved: Unresolved) => void,
  ): FormulaField[] | null {
    const step = `${from} ${tableId}`;
    if (tried.has(step)) return null;
    tried.add(step);
    // No name has as many dots, and no path as many steps.
    const longest = Math.min(parts.length, from + 2 * MAX_PATH_STEPS);
    for (let to = longest; to > from; to--) {
      const found = this.join(tableId, parts.slice(from, to));
      if (typeof found === "string") {
        if (found === "ambiguous" || to === from + 1) {
          const rest = parts.slice(
            from,
            found === "ambiguous" ? to : undefined,
          );
          const name = nameOf(rest);
          fail({ problem: found, at: from, tableId, name, through });
        }
        if (found === "ambiguous") return null;
        continue;
      }
      if (to === parts.length) return [found];
      const next = tableBehind(found);
      const ids = parts
        .slice(to)
        .flatMap((part) => ("id" in part ? [part.id] : []));
      if (next === "hidden" && ids.length === parts.length - to) {
        return [found, ...ids.map(hiddenField)];
      }
      if (next === "hidden" || next === null) {
        const problem = next ?? "no_link";
        fail({ problem, at: from + 0.5, tableId, name: "", through: found });
        continue;
      }
      const rest = this.follow(
        { tableId: next, from: to, through: found },
        parts,
        tried,
        fail,
      );
      if (rest) return [found, ...rest];
    }
    return null;
  }

  private join(tableId: string, parts: NamePart[]): FoundField {
    const [first] = parts;
    if (parts.length === 1 && "id" in first!) {
      const field = this.byId.get(first.id);
      return field?.tableId === tableId ? field : "missing";
    }
    return parts.every((part) => "name" in part)
      ? this.find(tableId, nameOf(parts))
      : "missing";
  }
}

export type Unresolved = {
  problem: "missing" | "ambiguous" | "no_link" | "hidden";
  /** The first part that leads nowhere. */
  at: number;
  /** Where it was looked for. */
  tableId: string;
  name: string;
  /** The field before it. */
  through: FormulaField | null;
};

/** Empty for an id, which is no name to show. */
const nameOf = (parts: NamePart[]) =>
  parts.every((part) => "name" in part)
    ? parts.map((part) => ("name" in part ? part.name : "")).join(".")
    : "";

/** Null when the field leads to nothing that has fields. */
function tableBehind(field: FormulaField): string | "hidden" | null {
  if (field.state === "hidden") return "hidden";
  if (field.type !== "link" || field.link?.kind !== "entry") return null;
  return field.link.target?.tableId ?? "hidden";
}

export const hiddenField = (id: string): FormulaField => ({
  id,
  tableId: "",
  name: "",
  type: "text",
  format: null,
  link: null,
  lookup: null,
  state: "hidden",
});

/** The type of a field within its table, with a link leading from there. */
export function typeOfField(
  field: FormulaField,
  schema: FormulaSchema,
  /** A lookup never reads a lookup, whatever the caller says. */
  throughLookup = false,
): Type {
  if (field.state === "hidden") return UNKNOWN;
  switch (field.type) {
    case "text":
    case "long_text":
    case "url":
    case "email":
    case "single_select":
    case "person":
    case "created_by":
    case "updated_by":
      return TEXT;
    case "multi_select":
      return { kind: "list", of: { kind: "text" } };
    case "number":
      return { kind: "number", format: field.format ?? { kind: "plain" } };
    case "checkbox":
      return BOOLEAN;
    case "date":
      return DAY;
    case "created_at":
    case "updated_at":
      return MOMENT;
    case "link": {
      if (!field.link) return UNKNOWN;
      const entry = {
        kind: "entry",
        to: field.link.kind,
        tableId: field.link.target?.tableId ?? null,
        paths: [[field.id]],
      } as const satisfies Type;
      return field.link.multiple ? { kind: "list", of: entry } : entry;
    }
    case "lookup": {
      const { lookup } = field;
      if (!lookup?.aggregation || throughLookup) return UNKNOWN;
      if (lookup.aggregation === "count") return NUMBER;
      const target = lookup.target && schema.field(lookup.target.fieldId);
      if (!target) return UNKNOWN;
      const type = typeOfField(target, schema, true);
      return lookup.aggregation === "list" && type.kind !== "list"
        ? type.kind === "unknown"
          ? type
          : { kind: "list", of: type }
        : type;
    }
    // Formulas cannot use it, whoever names it gets an error.
    case "file":
    case "button":
      return UNKNOWN;
    case "formula":
      return withFormat(field.result ?? null, field.format) ?? UNKNOWN;
  }
}
