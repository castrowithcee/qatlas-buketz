import type { BaseFieldType, FieldType, FieldValue } from "@/lib/fields/value";

/**
 * What the texts sent by a FieldInput stand for. Null: empty. The result is not checked, that is
 * up to the domain operation.
 */
export function readFieldValue(type: BaseFieldType, texts: string[]): unknown {
  const all = texts
    .map((text) => text.replace(/\r\n?/g, "\n"))
    .filter((text) => text !== "");
  if (type === "multi_select" || type === "file") return all;
  const one = all[0];
  if (one === undefined) return null;
  if (type === "number") return Number(one);
  if (type === "checkbox") return one === "true";
  return one;
}

/** A value as the texts of its input. */
export const fieldTexts = (value: FieldValue): string[] =>
  value === null ? [] : [value].flat().map(String);

/** A value as German text; null when it is empty. */
export function formatFieldValue(
  type: FieldType,
  value: FieldValue,
  choices: { id: string; name: string }[],
): string | null {
  if (value === null) return null;
  const name = (id: string) =>
    choices.find((choice) => choice.id === id)?.name ?? "Unbekannt";
  switch (type) {
    case "number":
      return String(value).replace(".", ",");
    case "date":
      return String(value).split("-").reverse().join(".");
    case "checkbox":
      return value ? "Ja" : "Nein";
    case "single_select":
    case "person":
      return name(String(value));
    case "multi_select":
      return [value].flat().map(String).map(name).join(", ");
    case "text":
      return String(value);
  }
}
