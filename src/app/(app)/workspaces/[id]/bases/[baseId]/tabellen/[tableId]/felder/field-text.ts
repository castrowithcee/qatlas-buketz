import type { BaseFieldLink, BaseFieldLookup } from "@/lib/bases";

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
