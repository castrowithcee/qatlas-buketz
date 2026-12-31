import type { PageImport, PageProblem } from "@/lib/import/pages";
import type { DroppedField } from "@/lib/import/pages/fields";
import type {
  PageExecutionResult,
  PageImportChange,
  PageImportError,
  PageImportStatus,
  PageProblemCode,
} from "@/lib/import/pages/rules";
import type { PreviewOutcome } from "@/lib/import/rules";
import { STORAGE_LIMIT_MESSAGE } from "../storage-limit-text";

export const STATUS_LABELS: Record<PageImportStatus, string> = {
  uploading: "Hochladen nicht abgeschlossen",
  reading: "Dateien werden gelesen",
  read: "Zuordnung offen",
  previewing: "Vorschau wird berechnet",
  previewed: "Vorschau fertig",
  executing: "Import läuft",
  executed: "Importiert",
  failed: "Fehlgeschlagen",
};

/** An archive of pages has no name of a source, only its format. */
export const sourceName = ({ format, source }: PageImport) =>
  format === "qatlas-one-page" ? "Seitenarchiv" : source;

export const OUTCOME_LABELS: Record<PreviewOutcome, string> = {
  new: "Neu",
  same: "Gleich",
  different: "Abweichend",
  invalid: "Kommt nicht mit",
  trashed: "Im Papierkorb",
};

export const RESULT_LABELS: Record<PageExecutionResult, string> = {
  created: "Neu angelegt",
  filled: "Inhalt nachgetragen",
  unchanged: "Unverändert",
  overwritten: "Überschrieben",
  trashed: "Im Papierkorb, nicht übernommen",
  rejected: "Nicht übernommen",
};

export const CHANGE_LABELS: Record<PageImportChange, string> = {
  title: "Titel",
  labels: "Etiketten",
  type: "Etiketten",
  parent: "Oberseite",
  content: "Inhalt",
  customFields: "Felder",
};

export const ERROR_TEXTS: Record<PageImportError, string> = {
  archive_password:
    "Das ZIP ist mit einem Passwort geschützt. Packe es ohne Passwort neu.",
  archive_damaged: "Das ZIP ist beschädigt. Packe es neu.",
  archive_too_large: "Entpackt ist das ZIP zu groß. Teile die Sammlung auf.",
  archive_unreadable: "Das ZIP lässt sich nicht lesen. Packe es neu.",
  archive_newer:
    "Die Datei stammt aus einer neueren Version von Qatlas One. Aktualisiere diese Instanz und importiere sie dann erneut.",
  archive_invalid:
    "Das Seitenarchiv ist beschädigt oder wurde verändert. Exportiere die Seiten neu.",
  archive_entries:
    "Im Seitenarchiv fehlen Dateien, oder es enthält fremde oder doppelte. Importiere es so, wie es exportiert wurde.",
  unsafe_path:
    "Ein Pfad in der Sammlung führt aus ihr heraus oder ist zu lang. Packe sie neu.",
  too_many_entries: "Die Sammlung hat zu viele Einträge. Teile sie auf.",
  no_markdown: "Die Sammlung enthält keine Markdown-Datei.",
  content_missing: "Die hochgeladenen Daten fehlen. Lade sie neu hoch.",
  parent_missing:
    "Die gewählte Oberseite gibt es nicht mehr. Wähle in der Zuordnung eine andere.",
  no_page_type:
    "Dem Import fehlte eine Einstellung, die er nicht mehr braucht. Versuche es erneut.",
  place_archived:
    "Der Ort wurde während des Imports archiviert. Stelle ihn wieder her und setze den Import fort.",
  storage_limit_reached: STORAGE_LIMIT_MESSAGE,
  internal: "Etwas ist schiefgegangen. Versuche es erneut.",
};

/** Errors that the same import can recover from. All others need a new upload. */
export const RETRYABLE: readonly PageImportError[] = [
  "internal",
  "parent_missing",
  "no_page_type",
  "storage_limit_reached",
];

const PROBLEM_TEXTS: Record<PageProblemCode, string> = {
  content_error: "Der Inhalt lässt sich nicht übernehmen.",
  content_missing: "Die hochgeladenen Daten fehlen.",
  parent_trashed: "Die Seite darüber liegt im Papierkorb.",
  parent_missing: "Die Seite darüber kommt nicht mit.",
  cycle: "Die Seite läge unter sich selbst.",
  invalid_type: "Ein Etikett ist nicht mehr aktiv.",
  invalid_value: "Ein Wert ist nicht mehr wählbar.",
  invalid_title: "Der Titel oder Name ist nicht erlaubt.",
  trashed: "Sie ist inzwischen im Papierkorb.",
  conflict: "Jemand hat sie inzwischen geändert. Das bleibt so.",
  restricted: "Nur bestimmte Personen dürfen dort etwas ändern.",
  locked: "Sie ist gesperrt. Das bleibt so.",
  forbidden: "Dir fehlt das Recht zum Überschreiben.",
  unavailable:
    "Die Datei lässt sich gerade nicht übernehmen. Ein späterer Import kann sie holen.",
  stale_preview: "Die Vorschau war veraltet. Beginne einen neuen Import.",
};

export const problemText = ({ code, field }: PageProblem) =>
  field
    ? `${CHANGE_LABELS[field]}: ${PROBLEM_TEXTS[code]}`
    : PROBLEM_TEXTS[code];

/** What of the values of fields does not come along. */
export const droppedFieldText = ({ name, reason, options }: DroppedField) =>
  `Feld „${name}“: ${
    {
      person: "Personen stehen nicht im Archiv.",
      no_field: "Hier gibt es kein Feld mit diesem Namen und Typ.",
      no_option: `Diese Optionen gibt es hier nicht: ${options.join(", ")}.`,
      invalid: "Der Wert ist nicht lesbar.",
    }[reason]
  }`;

const NOTE_TEXTS: Record<string, string> = {
  html_as_text: "HTML bleibt als Text stehen",
  footnote_as_text: "Eine Fußnote bleibt als Text stehen",
  unknown_directive: "Ein unbekannter Baustein bleibt als Text stehen",
  invalid_directive: "Ein unvollständiger Baustein bleibt als Text stehen",
  attribute_ignored: "Eine Angabe eines Bausteins fällt weg",
  code_info_ignored: "Zusatzangaben eines Codeblocks fallen weg",
  image_as_link: "Ein Bild von außen wird zum Link",
  address_removed: "Eine nicht erlaubte Adresse fällt weg, ihr Text bleibt",
  definition_ignored: "Eine unbenutzte Linkdefinition fällt weg",
  number_ignored: "Eine Aufgabe verliert ihre Listennummer",
  characters_removed: "Steuerzeichen fallen weg",
  shown_as_code: "Der ganze Text erscheint als Codeblock",
  unknown_block:
    "Diese Version von Qatlas One kennt einen Baustein nicht und behält ihn unverändert",
};

/** What the line of a finding counts: in an archive of pages the blocks. */
export type Unit = "Zeile" | "Baustein";

export const noteText = (
  { code, line }: { code: string; line: number },
  unit: Unit = "Zeile",
) =>
  `${unit} ${line}: ${NOTE_TEXTS[code] ?? "Ein Teil wird anders dargestellt"}.`;

export function contentErrorText(
  error: { code: string; line?: number; limit?: number },
  unit: Unit = "Zeile",
): string {
  const texts: Record<string, string> = {
    markdown_too_large: "Die Markdown-Datei ist zu groß.",
    not_utf8: "Die Datei ist nicht in UTF-8 gespeichert.",
    not_storable: "Der Text enthält Zeichen, die sich nicht speichern lassen.",
    too_many_blocks: "Die Seite hat zu viele Absätze.",
    page_too_large: "Die Seite wäre zu groß.",
    file_too_large: "Die Datei ist zu groß.",
    invalid_name: "Der Dateiname ist nicht erlaubt.",
    no_content: "Der Inhalt ließ sich schon beim Export nicht lesen.",
    invalid_content: "Der Inhalt ist beschädigt oder wurde verändert.",
    newer_format: "Der Inhalt stammt aus einer neueren Version von Qatlas One.",
    file_differs: "Die Datei ist beschädigt oder wurde verändert.",
    file_pending:
      "Die Datei fehlt im Archiv, weil der Virenscan beim Export noch lief.",
    file_blocked: "Die Datei fehlt im Archiv, weil der Virenscan sie sperrte.",
    file_replaced:
      "Die Datei fehlt im Archiv, weil sie während des Exports ersetzt wurde.",
    file_unavailable:
      "Die Datei fehlt im Archiv, weil sie sich beim Export nicht lesen ließ.",
  };
  const text = texts[error.code] ?? "Der Inhalt lässt sich nicht übernehmen.";
  return error.line ? `${text} (${unit} ${error.line})` : text;
}

export const BLOCKED_TEXTS = {
  parent_trashed: "Die Seite darüber liegt im Papierkorb.",
  parent_missing: "Die Seite darüber kommt nicht mit.",
  unavailable: "Die Datei lässt sich gerade nicht übernehmen.",
} as const;

const LINK_KINDS = {
  page: "Seite",
  file: "Datei",
  image: "Bild",
  issue: "Aufgabe",
  task: "Aufgabe",
  project: "Projekt",
  teamspace: "Teamspace",
  board: "Board",
  base: "Base",
  app: "App",
  account: "Erwähnung",
} as const;
const LINK_REASONS = {
  new: "Das Ziel kommt erst mit diesem Import.",
  dead: "Das Ziel fehlt in der Quelle.",
  outside: "Das Ziel liegt außerhalb des Archivs. Der Verweis wird zu Text.",
  ambiguous: "Es gibt mehrere mögliche Ziele.",
  no_task: "Es gibt keine passende Aufgabe. Der Link führt weiter zur Adresse.",
  trashed: "Das Ziel liegt im Papierkorb.",
  invalid: "Das Ziel kommt nicht mit.",
} as const;

export const linkText = (
  link: {
    line: number;
    text: string;
    kind: keyof typeof LINK_KINDS;
    reason: keyof typeof LINK_REASONS;
  },
  unit: Unit = "Zeile",
) =>
  `${unit} ${link.line}, ${LINK_KINDS[link.kind]}${link.text && ` „${link.text}“`}: ${LINK_REASONS[link.reason]}`;

export const GONE =
  "Diesen Import gibt es nicht mehr, oder dir fehlt jetzt die Berechtigung. Lade die Seite neu.";
export const CONFLICT =
  "Jemand hat den Import inzwischen geändert. Prüfe die Werte und versuche es erneut.";
export const ARCHIVED = "Dieser Ort ist archiviert und nimmt keine Seiten auf.";
