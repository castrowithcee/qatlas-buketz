import type { CsvAttribute } from "@/lib/import/columns";
import type {
  ExecutionResult,
  ImportStatus,
  MappingKind,
  PreviewOutcome,
  ProblemCode,
} from "@/lib/import/rules";

export const ATTRIBUTE_LABELS: Record<CsvAttribute, string> = {
  title: "Titel",
  description: "Beschreibung",
  status: "Status",
  type: "Aufgabentyp",
  priority: "Priorität",
  labels: "Etiketten",
  assignee: "Zuständige Person",
  planned: "Geplanter Termin",
  deadline: "Frist",
  milestone: "Meilenstein",
  originId: "Kennung in der Quelle",
  parent: "Hauptaufgabe",
  blockedBy: "Wartet auf",
};

export const KIND_LABELS: Record<MappingKind, string> = {
  status: "Status",
  type: "Aufgabentypen",
  label: "Etiketten",
  field: "Felder",
  option: "Auswahlwerte",
  person: "Personen",
};

export const STATUS_LABELS: Record<ImportStatus, string> = {
  uploaded: "Zuordnung offen",
  previewing: "Vorschau wird berechnet",
  previewed: "Vorschau fertig",
  executing: "Import läuft",
  executed: "Importiert",
  failed: "Fehlgeschlagen",
};

export const OUTCOME_LABELS: Record<PreviewOutcome, string> = {
  new: "Neu",
  same: "Gleich",
  different: "Abweichend",
  invalid: "Ungültig",
  trashed: "Im Papierkorb",
};

export const RESULT_LABELS: Record<ExecutionResult, string> = {
  created: "Neu angelegt",
  overwritten: "Überschrieben",
  unchanged: "Unverändert",
  trashed: "Im Papierkorb, nicht übernommen",
  rejected: "Nicht übernommen",
};

export const PROBLEM_LABELS: Record<ProblemCode, string> = {
  missing_reference: "Eine genannte Aufgabe fehlt.",
  cycle: "Das ergäbe einen Kreis.",
  trashed: "Eine betroffene Aufgabe liegt im Papierkorb.",
  invalid_value: "Der Wert wird nicht angenommen.",
  incomplete: "Ein Pflichtfeld ist leer.",
  conflict:
    "Inzwischen hat jemand die Aufgabe geändert. Sie bleibt, wie sie ist.",
  forbidden: "Dafür fehlt die Berechtigung.",
  stale_preview: "Die Vorschau war veraltet.",
};

// The operations word their reasons for the API. A reason that is not listed gets the fallback.
const REASONS: [RegExp, (...match: string[]) => string][] = [
  [
    /^Text follows a closing quote in the header/,
    () =>
      "In der Kopfzeile steht Text hinter einem schließenden Anführungszeichen. Prüfe das Trennzeichen.",
  ],
  [
    /^Text follows a closing quote/,
    () => "Hinter einem schließenden Anführungszeichen steht Text.",
  ],
  [
    /^Expected (\d+) values, found (\d+)/,
    (_, a, b) => `${a} Werte erwartet, ${b} gefunden.`,
  ],
  [
    /^Not a date in the format (\S+)\./,
    (_, format) => `Kein Datum im Format ${DATE_LABELS[format!] ?? format}.`,
  ],
  [/^A time of day needs/, () => "Für eine Uhrzeit fehlt die Zeitzone."],
  [
    /^Not a known value for yes or no/,
    () =>
      "Unbekannter Wert für Ja oder Nein. Trage ihn bei den eigenen Werten ein.",
  ],
  [
    /^Not a known priority/,
    () => "Unbekannte Priorität. Trage sie bei den eigenen Werten ein.",
  ],
  [
    /^Not a number with '(.)'/,
    (_, sign) =>
      `Keine Zahl mit „${sign}“ als Dezimalzeichen ohne Tausendertrennung.`,
  ],
  [/^A date field takes no time/, () => "Ein Datumsfeld nimmt keine Uhrzeit."],
  [/^Not a valid date/, () => "Kein gültiges Datum."],
  [/^It is there twice/, () => "Die Kennung kommt mehrfach vor."],
  [
    /^Expected 1 to (\d+) characters/,
    (_, max) => `Der Wert ist leer oder länger als ${max} Zeichen.`,
  ],
  [
    /^At most (\d+) characters/,
    (_, max) => `Der Wert ist länger als ${max} Zeichen.`,
  ],
  [/^At most (\d+) entries/, (_, max) => `Höchstens ${max} Einträge.`],
  [
    /^At most (\d+) tasks/,
    (_, max) => `Höchstens ${max} Aufgaben je Import. Teile die Datei auf.`,
  ],
  [
    /^At most (\d+) comments/,
    (_, max) => `Höchstens ${max} Kommentare je Import. Teile die Datei auf.`,
  ],
  [
    /^At most (\d+) rows/,
    (_, max) => `Höchstens ${max} Zeilen je Import. Teile die Datei auf.`,
  ],
  [/^At most (\d+) columns/, (_, max) => `Höchstens ${max} Spalten.`],
  [
    /^At most (\d+) custom fields/,
    (_, max) => `Höchstens ${max} eigene Felder.`,
  ],
  [
    /^Expected ISO 8601/,
    () => "Zeitpunkt nach ISO 8601 mit Z oder Zeitversatz erwartet.",
  ],
  [
    /^The file has no such column/,
    () => "Diese Spalte gibt es in der Datei nicht.",
  ],
  [/^The column is mapped twice/, () => "Eine Spalte ist doppelt zugeordnet."],
  [
    /^Another column is mapped to (it|this field)/,
    () => "Zwei Spalten haben dasselbe Ziel.",
  ],
  [
    /^The custom field needs a name/,
    () => "Ein eigenes Feld braucht einen Namen.",
  ],
  [
    /^A column has to be mapped to title/,
    () => "Ordne eine Spalte dem Titel zu.",
  ],
  [
    /^parent and blockedBy/,
    () =>
      "Hauptaufgabe und Wartet auf nennen Aufgaben mit ihrer Kennung. Ordne auch eine Spalte der Kennung in der Quelle zu.",
  ],
  [
    /^The tasks of the file are too large/,
    () =>
      "Die Aufgaben der Datei sind zu groß für einen Import. Teile die Datei auf.",
  ],
  [
    /^No row of the file can be imported\. The first problem is in line (\d+)(?:, column (\d+))?: (.*)$/s,
    (_, line, column, reason) =>
      `Keine Zeile lässt sich übernehmen. Das erste Problem steht in Zeile ${line}${column ? `, Spalte ${column}` : ""}: ${germanReason(reason!)}`,
  ],
  [/^The file has no data row/, () => "Die Datei hat keine Datenzeile."],
  [/^The file has no header row/, () => "Die Datei hat keine Kopfzeile."],
  [
    /^The file is not valid UTF-8/,
    () => "Die Datei ist nicht in UTF-8 gespeichert. Speichere sie als UTF-8.",
  ],
  [
    /^The quoted value that starts in line (\d+)/,
    (_, line) =>
      `Das Anführungszeichen aus Zeile ${line} wird nie geschlossen.`,
  ],
];

export const DATE_LABELS: Record<string, string> = {
  "yyyy-mm-dd": "JJJJ-MM-TT",
  "dd.mm.yyyy": "TT.MM.JJJJ",
  "dd/mm/yyyy": "TT/MM/JJJJ",
  "mm/dd/yyyy": "MM/TT/JJJJ",
};

export function germanReason(reason: string): string {
  for (const [pattern, text] of REASONS) {
    const match = pattern.exec(reason);
    if (match) return text(...match);
  }
  return "Der Wert wird nicht angenommen.";
}

export const PROPERTIES: Record<string, string> = {
  source: "Quelle",
  id: "Kennung",
  title: "Titel",
  description: "Beschreibung",
  status: "Status",
  type: "Aufgabentyp",
  priority: "Priorität",
  labels: "Etiketten",
  assignee: "Zuständige Person",
  planned: "Geplanter Termin",
  deadline: "Frist",
  milestone: "Meilenstein",
  parent: "Hauptaufgabe",
  blockedBy: "Wartet auf",
  customFields: "Eigene Felder",
  comments: "Kommentare",
};

/** Where in a file of the open format a failure sits, without anything the file holds. */
export function placeOf(path: readonly PropertyKey[]): string {
  const [first, index, property] = path;
  if (first !== "tasks") return PROPERTIES[String(first)] ?? "Datei";
  if (typeof index !== "number") return "Aufgaben";
  const name = PROPERTIES[String(property)];
  return name ? `Aufgabe ${index + 1}, ${name}` : `Aufgabe ${index + 1}`;
}
