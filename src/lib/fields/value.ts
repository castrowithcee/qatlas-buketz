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

/**
 * Never written, neither required nor with a default: filled by the entry itself, a lookup by what the
 * entry is linked with, and a formula by calculating it.
 */
export const COMPUTED_FIELD_TYPES = [
  "created_at",
  "updated_at",
  "created_by",
  "updated_by",
  "lookup",
  "formula",
] as const;

/** The types of a field of a base. Fields of tasks take FIELD_TYPES alone. */
export const BASE_FIELD_TYPES = [
  ...FIELD_TYPES,
  "long_text",
  "url",
  "email",
  ...COMPUTED_FIELD_TYPES,
  "link",
  "file",
  "button",
] as const;
export type BaseFieldType = (typeof BASE_FIELD_TYPES)[number];

export const isComputed = (type: BaseFieldType) =>
  (COMPUTED_FIELD_TYPES as readonly string[]).includes(type);

/** A button has no value: it is never written, filtered, sorted or read. */
export const holdsNoValue = (type: BaseFieldType) => type === "button";

export const hasOptions = (type: BaseFieldType) =>
  type === "single_select" || type === "multi_select";

/**
 * A checked value. Text, date (YYYY-MM-DD), option id and account id are strings, several options
 * linked objects and files an array of ids. Null is the empty value, which is neither 0 nor false.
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
export const LONG_TEXT_VALUE_MAX_LENGTH = 100_000;
export const URL_VALUE_MAX_LENGTH = 2_048;
export const EMAIL_VALUE_MAX_LENGTH = 254;
export const MAX_LINKS = 10_000;
/** Of an entry in one field, and as many that are attached to the entry itself. */
export const MAX_ENTRY_FILES = 100;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const invalid = (message: string): CheckedValue => ({ ok: false, message });
const valid = (value: FieldValue): CheckedValue => ({ ok: true, value });

/** Checks and normalizes a value for a field of the type. Nothing is converted between types. */
export function checkFieldValue(
  type: BaseFieldType,
  raw: unknown,
  references: ValueReferences,
): CheckedValue {
  if (isComputed(type) || holdsNoValue(type)) {
    return invalid("This field cannot be written.");
  }
  if (raw === null) return valid(null);
  switch (type) {
    case "text":
      return checkText(raw, TEXT_VALUE_MAX_LENGTH);
    case "long_text":
      return checkText(raw, LONG_TEXT_VALUE_MAX_LENGTH);
    case "url":
      return checkLine(
        raw,
        URL_VALUE_MAX_LENGTH,
        (url) => /^https?:\/\/[^/]/i.test(url) && URL.canParse(url),
        "Expected an http or https address.",
      );
    case "email":
      return checkLine(
        raw,
        EMAIL_VALUE_MAX_LENGTH,
        (email) => /^[^@]+@[^@]+\.[^@]+$/.test(email),
        "Expected an email address.",
      );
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
    // Only the form. What there is to name, the database tells when it writes the ids.
    case "link":
      return checkIds(raw, MAX_LINKS, "links");
    case "file":
      return checkIds(raw, MAX_ENTRY_FILES, "files");
    default:
      return invalid("This field cannot be written.");
  }
}

function checkIds(raw: unknown, most: number, what: string): CheckedValue {
  if (
    !Array.isArray(raw) ||
    !raw.every((id) => typeof id === "string" && UUID.test(id))
  ) {
    return invalid("Expected a list of ids.");
  }
  if (raw.length > most) return invalid(`At most ${most} ${what}.`);
  const ids = new Set(raw.map((id: string) => id.toLowerCase()));
  return valid(ids.size === 0 ? null : [...ids]);
}

function checkText(raw: unknown, maxLength: number): CheckedValue {
  if (typeof raw !== "string") return invalid("Expected a text.");
  if (raw.length > maxLength) {
    return invalid(`At most ${maxLength} characters.`);
  }
  // PostgreSQL stores neither of them.
  if (raw.includes("\0") || !raw.isWellFormed()) {
    return invalid("The text holds characters that cannot be stored.");
  }
  return valid(raw.trim() === "" ? null : raw);
}

/** A text without spaces and control characters, trimmed. */
function checkLine(
  raw: unknown,
  maxLength: number,
  fits: (line: string) => boolean,
  message: string,
): CheckedValue {
  const text = checkText(raw, maxLength);
  if (!text.ok || text.value === null) return text;
  const line = (text.value as string).trim();
  return !/[\s\p{Cc}]/u.test(line) && fits(line)
    ? valid(line)
    : invalid(message);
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
