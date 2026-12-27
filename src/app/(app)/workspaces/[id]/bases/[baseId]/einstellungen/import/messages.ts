import type {
  BaseException,
  BaseExecutionResult,
  BaseImportError,
  BaseImportStatus,
  BaseNotice,
  BasePreviewOutcome,
  BaseProblemCode,
  BaseReconciledOutcome,
  BaseStructureGap,
} from "@/lib/import/bases/rules";

export const GONE =
  "Diesen Import gibt es nicht mehr, oder dir fehlt jetzt die Berechtigung.";
export const CONFLICT =
  "Der Import wurde inzwischen geändert. Lade die Seite neu und versuche es erneut.";
export const ARCHIVED = "Die Base ist archiviert.";

export const STATUS_LABELS: Record<BaseImportStatus, string> = {
  uploading: "Hochladen nicht abgeschlossen",
  reading: "Datei wird gelesen",
  analyzed: "Spalten wählen",
  read: "Zuordnung offen",
  previewing: "Vorschau wird berechnet",
  previewed: "Vorschau fertig",
  executing: "Import läuft",
  executed: "Importiert",
  failed: "Fehlgeschlagen",
};

export const ERROR_TEXTS: Record<BaseImportError, string> = {
  invalid_json: "Die Datei ist kein gültiges JSON.",
  invalid_format: "Die Datei passt nicht zum Format buketz-base.",
  format_newer:
    "Die Datei hat eine neuere Version des Formats, als diese Instanz liest.",
  invalid_csv: "Die CSV-Datei lässt sich so nicht lesen.",
  too_large:
    "Die Datei ist zu groß oder enthält zu viel. Teile sie in mehrere Importe.",
  archive_password: "Das ZIP-Archiv ist mit einem Passwort geschützt.",
  archive_damaged: "Das ZIP-Archiv ist beschädigt.",
  archive_too_large:
    "Das ZIP-Archiv enthält zu viele Dateien oder ist entpackt zu groß.",
  archive_unreadable: "Das ZIP-Archiv lässt sich nicht lesen.",
  archive_entries:
    "Das ZIP-Archiv enthält andere Dateien, als die Beschreibung der Base nennt.",
  unsafe_path: "Das ZIP-Archiv enthält einen unzulässigen Pfad.",
  content_missing:
    "Die hochgeladene Datei ist nicht mehr vorhanden. Lade sie neu hoch.",
  base_archived:
    "Die Base ist archiviert. Hole sie zurück und versuche es erneut.",
  base_locked: "Die Base ist gesperrt. Entsperre sie und versuche es erneut.",
  base_restricted:
    "Die Base dürfen nur bestimmte Personen bearbeiten. Frag einen Verwalter der Base und versuche es dann erneut.",
  storage_limit_reached:
    "Der Workspace hat seine Speichergrenze erreicht. Lösche etwas endgültig, auch der Papierkorb zählt, oder frag die Instanz-Administration. Versuche es dann erneut.",
  internal: "Auf dem Server ist ein Fehler aufgetreten. Versuche es erneut.",
};
/** A failure that the same request can get past. */
export const RETRYABLE: readonly BaseImportError[] = [
  "internal",
  "base_archived",
  "base_locked",
  "base_restricted",
  "storage_limit_reached",
];

export const NOTICE_TEXTS: Record<BaseNotice, string> = {
  formula:
    "Formel: Die Werte kommen als Text, die Formel steht in der Beschreibung. Buketz rechnet nicht weiter.",
  formula_changed:
    "Die Formel ist hier eine andere als in der Quelle. Sie bleibt, wie sie ist.",
  unknown_type: "Unbekannter Feldtyp: Die Werte kommen als Text.",
  computed_type:
    "Die Quelle füllt das Feld selbst. Hier werden die Werte fest übernommen.",
  files: "Dateien: Aus der Datei kommen nur die Namen als Text.",
  outside_link:
    "Verknüpfung nach außerhalb der Datei: Die Namen kommen als Text.",
  lookup_as_text:
    "Nachgeschlagener Wert: Er kommt als Text und wird nicht mehr nachgeführt.",
  target_left_out:
    "Wird ausgelassen, weil die verknüpfte Tabelle ausgelassen ist.",
  other_side_apart: "Die Gegenseite der Verknüpfung bleibt ein eigenes Feld.",
  text_shortened: "Name oder Beschreibung wird gekürzt.",
  name_field_added: "Die Tabelle bekommt ein eigenes Feld für den Namen.",
};

export const OUTCOME_LABELS: Record<BasePreviewOutcome, string> = {
  new: "Neu",
  same: "Unverändert",
  different: "Abweichend",
  invalid: "Nicht übernehmbar",
  skipped: "Ausgelassen",
};

export const EXCEPTION_TEXTS: Record<BaseException, string> = {
  invalid_value: "Der Wert passt nicht zum Feld.",
  not_mapped: "Dafür ist nichts zugeordnet.",
  unknown_option: "Diese Option gibt es nicht.",
  unknown_person: "Diese Person nennt die Datei nicht.",
  unknown_file: "Diese Datei nennt die Quelle nicht.",
  missing_file: "Der Inhalt der Datei fehlt im Archiv.",
  damaged_file:
    "Der Inhalt der Datei passt nicht zu den Angaben im Archiv und bleibt draußen.",
  large_file: "Die Datei ist zu groß.",
  unavailable_file: "Diese Datei steht gerade nicht zur Verfügung.",
  too_many_files: "So viele Dateien nimmt ein Eintrag nicht.",
  inactive_option: "Die Option ist nicht mehr aktiv.",
  missing_link: "Ein verknüpfter Eintrag fehlt.",
  too_many_links: "Das Feld nimmt nur eine Verknüpfung.",
  link_taken: "Der verknüpfte Eintrag ist schon vergeben.",
  outside_link: "Verknüpfung nach außerhalb, als Text übernommen.",
  hidden: "In der Quelle nicht sichtbar, nur die Anzahl ist bekannt.",
  required: "Ein Pflichtfeld bleibt leer.",
  other_result:
    "Die Formel ergibt hier etwas anderes. In der Quelle steht dieser Wert.",
  in_trash:
    "Der Eintrag liegt im Papierkorb. Er wird weder neu angelegt noch zurückgeholt.",
  more_exceptions: "Weitere Ausnahmen dieses Eintrags sind nicht aufgeführt.",
};

/** What the format knows and no import takes over, by its name in the file. */
export const NOT_IMPORTED_TEXTS: Record<string, string> = {
  automations: "Regeln",
  webhooks: "Webhooks",
  apps: "Apps",
  "tables.comments": "Kommentare",
  "base.timeZone": "Zeitzone der Base",
  "base.symbol": "Symbol der Base",
  "entries.attachments": "An Einträge angehängte Dateien",
  folders: "Ordner der Dateien",
};

export const RESULT_LABELS: Record<BaseExecutionResult, string> = {
  created: "Neu angelegt",
  unchanged: "Unverändert",
  overwritten: "Überschrieben",
  rejected: "Nicht übernommen",
  skipped: "Ausgelassen",
};

export const PROBLEM_TEXTS: Record<BaseProblemCode, string> = {
  forbidden: "Dafür fehlt die Berechtigung.",
  conflict:
    "Inzwischen hat jemand den Eintrag geändert. Er bleibt, wie er ist.",
  stale_preview: "Die Vorschau war veraltet.",
  not_created: "Tabelle, Feld oder Option dafür ließ sich nicht anlegen.",
  required: "Ein Pflichtfeld ist leer.",
  invalid_value: "Der Wert wird nicht angenommen.",
  missing_link: "Ein verknüpfter Eintrag fehlt.",
  link_taken: "Der verknüpfte Eintrag ist schon vergeben.",
  missing_file: "Eine Datei ließ sich nicht übernehmen.",
  too_many_files: "So viele Dateien nimmt ein Eintrag nicht.",
  in_trash: "Der Eintrag liegt im Papierkorb und bleibt dort.",
};

export const RECONCILED_LABELS: Record<BaseReconciledOutcome, string> = {
  complete: "Vollständig",
  different: "Abweichend",
  missing: "Fehlt",
  skipped: "Ausgelassen",
};

export const GAP_TEXTS: Record<BaseStructureGap, string> = {
  missing: "fehlt",
  not_required: "ist kein Pflichtfeld geworden",
  no_default: "hat keinen Standardwert",
  still_active: "ist noch aktiv",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALUE_MAX = 300;

/** A value of the preview as text. `names`: ids of options, persons and entries to what they are called. */
export function valueText(
  value: unknown,
  names: ReadonlyMap<string, string>,
  /** What an id without a name stands for. */
  unnamed = "verknüpfter Eintrag",
): string {
  if (value === null || value === undefined || value === "") return "leer";
  if (typeof value === "boolean") return value ? "Ja" : "Nein";
  if (Array.isArray(value)) {
    return value.length === 0
      ? "leer"
      : value.map((one) => valueText(one, names, unnamed)).join(", ");
  }
  if (typeof value === "object") {
    const { originId } = value as { originId: string };
    return names.get(originId) ?? originId;
  }
  const text = String(value);
  const named = names.get(text) ?? (UUID.test(text) ? unnamed : text);
  return named.length > VALUE_MAX
    ? `${named.slice(0, VALUE_MAX).toWellFormed()}…`
    : named;
}
