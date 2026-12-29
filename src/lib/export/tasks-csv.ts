import type { FieldType, FieldValue } from "../fields/value";
import { BUKETZ_CSV_MARKER, joinList, protectCell } from "../import/buketz-csv";
import type { CsvDelimiter } from "../import/csv";
import type { TaskDate } from "../tasks/rules";

/** The CSV of the tasks of a project, as the import of Buketz reads it. Without database access. */

export type ExportedTask = {
  id: string;
  shortId: string;
  title: string;
  description: string;
  status: string;
  type: string | null;
  priority: string;
  labels: string[];
  assignee: string | null;
  agent: { name: string; account: { name: string } } | null;
  planned: TaskDate | null;
  deadline: TaskDate | null;
  milestone: boolean;
  customFields: Record<string, FieldValue>;
  parent: { id: string } | null;
  hiddenParent: boolean;
  blockedBy: { id: string }[];
  hiddenDependencies: { blockedBy: number };
};
export type ExportedField = { id: string; name: string; type: FieldType };
/** What the ids of a task stand for, in the words that the import matches. */
export type Names = Record<
  "status" | "type" | "label" | "person" | "option",
  ReadonlyMap<string, string>
>;

const BEFORE = [
  "Titel",
  "Beschreibung",
  "Status",
  "Typ",
  "Priorität",
  "Etiketten",
  "Zuständig",
  "Geplant",
  "Fällig",
  "Meilenstein",
  "Hauptaufgabe",
  "Blockiert von",
];
// The import leaves these out: what they name cannot be in the file, and a task gets a short id of its own there.
const AFTER = [
  "Hauptaufgabe außerhalb",
  "Blockiert von außerhalb",
  "Verborgene Hauptaufgabe",
  "Verborgene Abhängigkeiten",
  // The import enters nobody's agent.
  "Agent",
  "Kurz-ID",
];

/** Every cell is quoted, so that no spreadsheet splits one. */
export const csvLine = (cells: string[], delimiter: CsvDelimiter) =>
  `${cells.map((cell) => `"${protectCell(cell).replaceAll('"', '""')}"`).join(delimiter)}\r\n`;

/** With a byte order mark, without which Excel does not read UTF-8. */
export const csvHeader = (fields: ExportedField[], delimiter: CsvDelimiter) =>
  `\ufeff${csvLine(
    [BUKETZ_CSV_MARKER, ...BEFORE, ...fields.map(({ name }) => name), ...AFTER],
    delimiter,
  )}`;

const dateCell = (date: TaskDate | null) =>
  !date ? "" : "date" in date ? date.date : `${date.at} ${date.timeZone}`;

function fieldCell(
  type: FieldType,
  value: FieldValue | undefined,
  names: Names,
): string {
  if (value === undefined || value === null) return "";
  switch (type) {
    case "checkbox":
      return value ? "ja" : "nein";
    case "single_select":
      return names.option.get(value as string) ?? "";
    case "multi_select":
      return joinList(
        (value as string[]).flatMap((id) => names.option.get(id) ?? []),
      );
    case "person":
      return names.person.get(value as string) ?? "";
    default:
      return String(value);
  }
}

/** ids: the tasks of the file. A reference to another one would make the import refuse the row. */
export function csvRow(
  task: ExportedTask,
  fields: ExportedField[],
  names: Names,
  ids: ReadonlySet<string>,
  delimiter: CsvDelimiter,
): string {
  const parent = task.parent?.id;
  const blockers = task.blockedBy.map(({ id }) => id);
  const named = (map: ReadonlyMap<string, string>, id: string | null) =>
    (id && map.get(id)) || "";
  return csvLine(
    [
      task.id,
      task.title,
      task.description,
      named(names.status, task.status),
      named(names.type, task.type),
      task.priority,
      joinList(task.labels.flatMap((id) => names.label.get(id) ?? [])),
      named(names.person, task.assignee),
      dateCell(task.planned),
      dateCell(task.deadline),
      task.milestone ? "ja" : "nein",
      parent && ids.has(parent) ? parent : "",
      joinList(blockers.filter((id) => ids.has(id))),
      ...fields.map(({ id, type }) =>
        fieldCell(type, task.customFields[id], names),
      ),
      parent && !ids.has(parent) ? parent : "",
      joinList(blockers.filter((id) => !ids.has(id))),
      task.hiddenParent ? "ja" : "",
      task.hiddenDependencies.blockedBy
        ? String(task.hiddenDependencies.blockedBy)
        : "",
      task.agent ? `${task.agent.name} (${task.agent.account.name})` : "",
      task.shortId,
    ],
    delimiter,
  );
}
