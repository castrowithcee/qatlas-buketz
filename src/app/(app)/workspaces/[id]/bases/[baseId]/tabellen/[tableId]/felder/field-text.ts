import { BASE_FIELD_TYPE_LABELS } from "@/app/_ui/field-type-labels";
import type { BaseField, BaseFieldLink, BaseFieldLookup } from "@/lib/bases";

const FORMATS = { percent: "Prozent", currency: "Betrag" };

/** A number is called by its format. */
export function typeText({ type, format }: Pick<BaseField, "type" | "format">) {
  return type === "number" && format && format.kind !== "plain"
    ? FORMATS[format.kind]
    : BASE_FIELD_TYPE_LABELS[type];
}

const LINKED = {
  task: "Aufgaben",
  project: "Projekten",
  page: "Seiten",
} as Record<string, string>;

/** `table`: null when the actor does not see it. */
export function linkText(
  { kind, multiple }: Pick<BaseFieldLink, "kind" | "multiple">,
  table: string | null,
  base?: string | null,
): string {
  const to =
    kind === "entry"
      ? table === null
        ? null
        : `${table}${base ? ` in der Base ${base}` : ""}`
      : LINKED[kind]!;
  const amount = multiple ? "mehrere Ziele" : "ein Ziel";
  return to === null
    ? `Verknüpfung, ${amount}, Ziel: Keine Berechtigung`
    : `Verknüpfung zu ${to}, ${amount}`;
}

const READ = {
  sum: "Summe von",
  average: "Durchschnitt von",
  min: "Kleinster Wert von",
  max: "Größter Wert von",
  list: "",
};

/** `field` and `through`: null when the actor does not see them. */
export function lookupText(
  aggregation: BaseFieldLookup["aggregation"],
  field: string | null,
  through: string | null,
): string {
  const via = through === null ? "" : ` über ${through}`;
  if (aggregation === "count") return `Anzahl${via}`;
  if (aggregation === null || field === null) {
    return `Wert aus Verknüpfung${via}: Keine Berechtigung`;
  }
  const what = `${READ[aggregation]} ${field}`.trim();
  return `Wert aus Verknüpfung: ${what}${via}`;
}
