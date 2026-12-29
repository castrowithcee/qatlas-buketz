import type { BaseEntry, BasePerson } from "@/lib/bases";
import { readCell, REQUIRED } from "./cell-text";
import {
  entryName,
  isEditable,
  sameTexts,
  textsOf,
  type Texts,
} from "./entry-text";
import type { EntryField } from "./types";
import type { Job, Problem } from "./write-entries";

export const GONE = "Diesen Eintrag gibt es hier nicht mehr.";

const counted = (count: number, one: string, many: string) =>
  `${count.toLocaleString("de-DE")} ${count === 1 ? one : many}`;

/** The names in cells for a person, each once. Who has them is found out on the server. */
export const pastedNames = (
  rows: string[][],
  cells: EntryField[],
): string[] => [
  ...new Set(
    rows.flatMap((row) =>
      cells.flatMap(({ type }, column) =>
        type === "person" ? row[column]?.trim() || [] : [],
      ),
    ),
  ),
];

/**
 * What pasted cells change, value by value: the valid ones become jobs, every other one a problem
 * that names its place, its text and the reason.
 */
export function planCells({
  rows,
  entries,
  cells,
  canAdd,
  presets,
  fields,
  people,
}: {
  /** The texts of each row from the first of `cells` on. A missing one leaves its value alone. */
  rows: string[][];
  /** Those the first rows belong to, undefined for one that is gone. The other rows are new ones. */
  entries: (BaseEntry | undefined)[];
  cells: EntryField[];
  canAdd: boolean;
  /** What a new entry gets from the view. */
  presets: Texts;
  /** All of the table. */
  fields: EntryField[];
  /** Everybody with one of the pasted names, and whom the entries name. */
  people: BasePerson[];
}): { jobs: Job[]; problems: Problem[]; notes: string[] } {
  const jobs: Job[] = [];
  const problems: Problem[] = [];
  const left = new Set<string>();
  const seen = new Set<string>();
  let homeless = 0;
  rows.forEach((row, at) => {
    const entry = entries[at];
    const isNew = at >= entries.length;
    if (isNew && row.every((text) => text.trim() === "")) return;
    if (isNew && !canAdd) {
      homeless++;
      return;
    }
    const label = `Zeile ${at + 1}${entry ? ` („${entryName(entry, fields, people)}“)` : ""}`;
    if (!isNew && !entry) return void problems.push({ label, reason: GONE });
    // With several values it stands in several groups.
    if (entry && seen.has(entry.id)) {
      return void problems.push({
        label,
        reason: "Der Eintrag steht in mehreren dieser Zeilen.",
      });
    }
    if (entry) seen.add(entry.id);
    const values: Texts = {};
    const entered: Job["entered"] = {};
    cells.forEach((field, column) => {
      const text = row[column];
      if (text === undefined) return;
      if (!isEditable(field)) return void left.add(field.name);
      const current = textsOf(entry?.values[field.id]);
      const read = readCell(field, text, people, current);
      const refuse = (reason: string) =>
        void problems.push({ label, field: field.name, text, reason });
      if (read.reason !== undefined) return refuse(read.reason);
      if (entry && sameTexts(read.texts, current)) return;
      if (field.required && read.texts.length === 0) return refuse(REQUIRED);
      values[field.id] = read.texts;
      entered[field.id] = text;
    });
    if (Object.keys(values).length === 0) return;
    jobs.push({
      label,
      entry,
      values: entry ? values : { ...presets, ...values },
      entered,
    });
  });
  const beside = Math.max(0, ...rows.map((row) => row.length)) - cells.length;
  return {
    jobs,
    problems,
    notes: [
      ...(left.size > 0
        ? [
            `Übergangen, weil sich diese Felder hier nicht ändern lassen: ${[...left].join(", ")}.`,
          ]
        : []),
      ...(homeless > 0
        ? [
            `${counted(homeless, "Zeile hatte", "Zeilen hatten")} keinen Platz. Neue Einträge entstehen beim Einfügen nur ohne Sortierung und ohne Gruppen.`,
          ]
        : []),
      ...(beside > 0
        ? [`${counted(beside, "Spalte hatte", "Spalten hatten")} keinen Platz.`]
        : []),
    ],
  };
}
