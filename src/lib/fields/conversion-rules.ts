import { normalizeEntryName } from "@/lib/catalogs/rules";
import {
  checkFieldValue,
  FIELD_TYPES,
  type BaseFieldType,
  type FieldType,
  type FieldValue,
  type ValueReferences,
} from "./value";

/**
 * The one rule for turning a value of one field type into one of another. Without database access,
 * so preview and conversion share it and client components can use it too. A value is only taken
 * over when there is exactly one thing it can mean.
 */

const SELECTS = ["single_select", "multi_select"] as const;
/** What a text can be read as. */
const READ_AS = ["number", "date", "checkbox"] as const;
const LINES = ["long_text", "url", "email"] as const;

/** The types each type of a field of a base can be converted to. Every other pair is refused as a whole. */
export const BASE_CONVERSIONS: Record<BaseFieldType, readonly BaseFieldType[]> =
  {
    text: [...READ_AS, ...SELECTS, ...LINES],
    long_text: ["text", ...READ_AS, ...SELECTS, "url", "email"],
    url: ["text", ...SELECTS, "long_text"],
    email: ["text", ...SELECTS, "long_text"],
    number: ["text", ...SELECTS, "long_text"],
    date: ["text", ...SELECTS, "long_text"],
    checkbox: ["text", ...SELECTS, "long_text"],
    single_select: ["text", ...READ_AS, "multi_select", ...LINES],
    multi_select: ["text", ...READ_AS, "single_select", ...LINES],
    // The name of an account is not unique, and a copy of it would outlive a deleted account.
    person: [],
    // Rows of their own instead of values.
    link: [],
    file: [],
    button: [],
    lookup: [],
    formula: [],
    created_at: [],
    updated_at: [],
    created_by: [],
    updated_by: [],
  };

/** The same for custom fields of tasks and projects, which have fewer types. */
export const CONVERSIONS = Object.fromEntries<readonly FieldType[]>(
  FIELD_TYPES.map((from) => [
    from,
    FIELD_TYPES.filter((to) => BASE_CONVERSIONS[from].includes(to)),
  ]),
) as Record<FieldType, readonly FieldType[]>;

export const canConvert = (from: BaseFieldType, to: BaseFieldType) =>
  BASE_CONVERSIONS[from].includes(to);

/** Names of new options in a preview, which always gives their number as well. */
export const PREVIEW_OPTION_NAMES = 100;

type FilledValue = Exclude<FieldValue, null>;

/** Names of the options of the field by lower case id. */
type OptionNames = ReadonlyMap<string, string>;

/** A value of a convertible type as people read it. */
export function fieldValueText(
  type: BaseFieldType,
  value: FilledValue,
  options: OptionNames,
): string {
  switch (type) {
    case "checkbox":
      return value ? "Ja" : "Nein";
    case "single_select":
    case "multi_select":
      return [value]
        .flat()
        .map((id) => options.get(String(id)) ?? "")
        .join(", ");
    default:
      return String(value);
  }
}

/** The value to check, the name of an option that has to be there, or null: not convertible. */
export type ConvertedValue = { value: unknown } | { option: string } | null;

export function convertFieldValue(
  from: BaseFieldType,
  to: BaseFieldType,
  value: FilledValue,
  options: OptionNames,
): ConvertedValue {
  if (!canConvert(from, to)) throw new Error("No conversion for these types");
  if (from === "single_select" && to === "multi_select") {
    return { value: [value] };
  }
  if (from === "multi_select" && to !== "text" && to !== "long_text") {
    const [only, ...others] = value as string[];
    if (only === undefined || others.length > 0) return null;
    return to === "single_select"
      ? { value: only }
      : convertFieldValue("single_select", to, only, options);
  }
  return fromText(to, fieldValueText(from, value, options));
}

function fromText(to: BaseFieldType, text: string): ConvertedValue {
  const trimmed = text.trim();
  switch (to) {
    case "text":
    case "long_text":
    // Whether it is an address, the check of the value tells.
    case "url":
    case "email":
      return { value: text };
    case "number":
      return parseNumber(trimmed);
    case "date":
      return parseDate(trimmed);
    case "checkbox":
      if (/^(ja|yes|true)$/i.test(trimmed)) return { value: true };
      return /^(nein|no|false)$/i.test(trimmed) ? { value: false } : null;
    case "single_select":
    case "multi_select": {
      const option = normalizeEntryName(text);
      return option === null ? null : { option };
    }
    default:
      return null;
  }
}

/** Beyond this many digits a number no longer holds every one of them. */
const EXACT_DIGITS = 15;

function parseNumber(text: string): ConvertedValue {
  // A leading zero marks a code, such as a postal code, and not a number.
  const match = /^(-?)(0|[1-9]\d*)(?:[.,](\d+))?$/.exec(text);
  if (!match) return null;
  const [, sign = "", whole = "", fraction = ""] = match;
  // 1.234 and 1,234 are a thousand and something in one language and one and a bit in another.
  if (fraction.length === 3 && whole !== "0" && whole.length <= 3) return null;
  if (`${whole}${fraction}`.replace(/^0+/, "").length > EXACT_DIGITS) {
    return null;
  }
  return { value: Number(`${sign}${whole}.${fraction || "0"}`) };
}

function parseDate(text: string): ConvertedValue {
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return { value: text };
  // With dots the day always comes first. With slashes the order depends on the country.
  const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text);
  if (!match) return null;
  const [, day = "", month = "", year = ""] = match;
  return {
    value: `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`,
  };
}

/** An option of the field as it is, those to prefer for a name first. */
export type ExistingOption = { id: string; name: string; active: boolean };

export type ConversionPlan = {
  /**
   * What becomes of each value, in their order, with the name of the option its text stands for.
   * Null: not convertible.
   */
  results: ({ value: FilledValue; option: string | null } | null)[];
  newOptions: { id: string; name: string }[];
  /** Inactive options that are chosen again. */
  reactivatedOptions: { id: string; name: string }[];
};

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, "de", { numeric: true });

/**
 * Converts values that the field has now. A text takes the first option of its name, equal texts
 * without one share a new option.
 */
export function planConversion(
  from: BaseFieldType,
  to: BaseFieldType,
  values: FilledValue[],
  existing: ExistingOption[],
  newId: () => string,
): ConversionPlan {
  const planner = conversionPlanner(from, to, existing, newId);
  return { results: values.map(planner.convert), ...planner.options() };
}

/** The same for values that come one after the other. options tells of those converted until then. */
export function conversionPlanner(
  from: BaseFieldType,
  to: BaseFieldType,
  existing: ExistingOption[],
  newId: () => string,
): {
  convert: (value: FilledValue) => ConversionPlan["results"][number];
  options: () => Omit<ConversionPlan, "results">;
} {
  const names = new Map(existing.map(({ id, name }) => [id, name]));
  const reusable = new Map<string, ExistingOption>();
  for (const option of existing) {
    if (!reusable.has(option.name)) reusable.set(option.name, option);
  }
  const created = new Map<string, string>();
  const reactivated = new Set<ExistingOption>();
  // What a value refers to already can stay, even when it can no longer be chosen.
  const optionIds = new Set(names.keys());
  const references: ValueReferences = { optionIds, accountIds: new Set() };
  const idOf = (name: string) => {
    const found = reusable.get(name);
    if (found) {
      if (!found.active) reactivated.add(found);
      return found.id;
    }
    const id = created.get(name) ?? newId();
    created.set(name, id);
    optionIds.add(id);
    return id;
  };
  const convert = (value: FilledValue) => {
    const converted = convertFieldValue(from, to, value, names);
    if (converted === null) return null;
    const option = "option" in converted ? converted.option : null;
    let raw = "value" in converted ? converted.value : null;
    if (option !== null) {
      raw = to === "multi_select" ? [idOf(option)] : idOf(option);
    }
    const checked = checkFieldValue(to, raw, references);
    return checked.ok && checked.value !== null
      ? { value: checked.value, option }
      : null;
  };
  return {
    convert,
    options: () => ({
      newOptions: [...created].map(([name, id]) => ({ id, name })).sort(byName),
      reactivatedOptions: [...reactivated]
        .map(({ id, name }) => ({ id, name }))
        .sort(byName),
    }),
  };
}
