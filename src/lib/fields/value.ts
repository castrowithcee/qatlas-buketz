/**
 * The one type check of field values. Defaults of a binding use it, and whatever else takes a
 * value has to as well, so that a value means the same everywhere.
 */

export const FIELD_TYPES = [
  "text",
  "number",
  "date",
  "checkbox",
  "single_select",
  "multi_select",
  "person",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const hasOptions = (type: FieldType) =>
  type === "single_select" || type === "multi_select";

/**
 * A checked value. Text, date (YYYY-MM-DD), option id and account id are strings, several options
 * an array of ids. Null is the empty value, which is neither 0 nor false.
 */
export type FieldValue = string | number | boolean | string[] | null;

/** What a value may refer to; lower case ids. */
export type ValueReferences = {
  /** Options of this field that can be chosen. */
  optionIds: ReadonlySet<string>;
  /** Accounts that can be chosen. */
  accountIds: ReadonlySet<string>;
};

export type CheckedValue =
  { ok: true; value: FieldValue } | { ok: false; message: string };

export const TEXT_VALUE_MAX_LENGTH = 10_000;

const invalid = (message: string): CheckedValue => ({ ok: false, message });
const valid = (value: FieldValue): CheckedValue => ({ ok: true, value });

/** Checks and normalizes a value for a field of the type. Nothing is converted between types. */
export function checkFieldValue(
  type: FieldType,
  raw: unknown,
  references: ValueReferences,
): CheckedValue {
  if (raw === null) return valid(null);
  switch (type) {
    case "text":
      if (typeof raw !== "string") return invalid("Expected a text.");
      if (raw.length > TEXT_VALUE_MAX_LENGTH) {
        return invalid(`At most ${TEXT_VALUE_MAX_LENGTH} characters.`);
      }
      // PostgreSQL stores neither of them.
      if (raw.includes("\0") || !raw.isWellFormed()) {
        return invalid("The text holds characters that cannot be stored.");
      }
      return valid(raw.trim() === "" ? null : raw);
    case "number":
      if (typeof raw !== "number" || !Number.isFinite(raw)) {
        return invalid("Expected a number.");
      }
      return valid(raw === 0 ? 0 : raw); // -0 becomes 0
    case "date":
      return typeof raw === "string" && isCalendarDate(raw)
        ? valid(raw)
        : invalid("Expected a date as YYYY-MM-DD.");
    case "checkbox":
      return typeof raw === "boolean"
        ? valid(raw)
        : invalid("Expected true or false.");
    case "single_select": {
      const id = referenced(raw, references.optionIds);
      return id
        ? valid(id)
        : invalid("Expected the id of an active option of this field.");
    }
    case "multi_select": {
      if (!Array.isArray(raw)) return invalid("Expected a list of option ids.");
      const ids = raw.map((entry) => referenced(entry, references.optionIds));
      if (!ids.every((id) => id !== null)) {
        return invalid("Expected only ids of active options of this field.");
      }
      return valid(ids.length === 0 ? null : [...new Set(ids)]);
    }
    case "person": {
      const id = referenced(raw, references.accountIds);
      return id
        ? valid(id)
        : invalid("Expected the id of an account in this workspace.");
    }
  }
}

function referenced(raw: unknown, known: ReadonlySet<string>): string | null {
  const id = typeof raw === "string" ? raw.toLowerCase() : "";
  return known.has(id) ? id : null;
}

export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}
