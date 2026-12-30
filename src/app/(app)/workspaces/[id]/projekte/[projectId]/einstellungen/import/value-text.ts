import type { Difference, UnmappedValue } from "@/lib/import/compare";
import type { LinkError, Reference } from "@/lib/import/links";
import type { Problem } from "@/lib/import/rules";
import { dateText } from "../../aufgaben/detail/history-text";
import { PRIORITY_LABELS } from "../../aufgaben/values";
import { germanReason, PROBLEM_LABELS, PROPERTIES } from "./messages";

/** Values of an import in words. Without database access. */

export type Names = {
  /** Catalog entries, people, fields and options by id. */
  names: ReadonlyMap<string, string>;
  /** Titles of tasks in Qatlas One that the values refer to, by id. */
  titles: ReadonlyMap<string, string>;
};

const EMPTY = "leer";
const GONE = "(nicht mehr vorhanden)";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CUSTOM = "customFields.";

export function fieldLabel(field: string, { names }: Names): string {
  if (field.startsWith(CUSTOM)) {
    return names.get(field.slice(CUSTOM.length)) ?? "Eigenes Feld";
  }
  return (
    { comments: "Kommentare", milestone: "Meilenstein" }[field] ??
    PROPERTIES[field] ??
    "Weitere Angabe"
  );
}

function reference(
  { originId, taskId, hidden }: Reference,
  { titles }: Names,
): string {
  if (hidden) return "eine Aufgabe, die du nicht sehen darfst";
  const title = taskId === null ? undefined : titles.get(taskId);
  if (title !== undefined) return `„${title}“`;
  return originId === null ? GONE : `Aufgabe mit Kennung „${originId}“`;
}

export function valueText(field: string, value: unknown, known: Names): string {
  if (
    value === null ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  ) {
    return EMPTY;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => valueText(field, entry, known)).join(", ");
  }
  if (typeof value === "boolean") return value ? "Ja" : "Nein";
  if (typeof value === "number") return String(value).replace(".", ",");
  if (field === "planned" || field === "deadline") return dateText(value);
  if (typeof value === "object") return reference(value as Reference, known);
  const text = String(value);
  if (field === "priority") {
    return (PRIORITY_LABELS as Record<string, string>)[text] ?? text;
  }
  if (field === "title" || field === "description") return text;
  if (UUID.test(text)) return known.names.get(text) ?? GONE;
  return DATE.test(text) ? text.split("-").reverse().join(".") : text;
}

export const changeTexts = (change: Difference, known: Names) => ({
  label: fieldLabel(change.field, known),
  before: valueText(change.field, change.oldValue, known),
  after: valueText(change.field, change.newValue, known),
});

/** A value of the source, as the source calls it. */
export function unmappedText(
  { field, name, value, reason, message }: UnmappedValue,
  known: Names,
): string {
  const label = name ?? fieldLabel(field, known);
  const shown = [value].flat().map(String).join(", ");
  const why =
    reason === "not_mapped"
      ? "Kein Ziel zugeordnet."
      : reason === "trashed"
        ? "Die genannte Aufgabe liegt im Papierkorb."
        : germanReason(message ?? "");
  return `${label}: ${shown}. ${why}`;
}

const listed = (ids: string[]) =>
  ids.length === 0 ? "" : ` Kennung: ${ids.join(", ")}`;

export const linkErrorText = (
  { code, field, references }: LinkError,
  known: Names,
) =>
  field === null
    ? "Die Aufgabe wurde schon importiert, du siehst sie aber nicht mehr."
    : `${fieldLabel(field, known)}: ${PROBLEM_LABELS[code]}${listed(references)}`;

export function problemText(
  { code, field, message, references }: Problem,
  known: Names,
): string {
  const why =
    code === "forbidden" && message !== null
      ? "Überschreiben darf nur ein Projektverwalter."
      : code === "invalid_value" && message !== null
        ? germanReason(message)
        : (PROBLEM_LABELS[code] ?? "Das ließ sich nicht übernehmen.");
  const of = field === null ? "" : `${fieldLabel(field, known)}: `;
  return `${of}${why}${listed(references)}`;
}
