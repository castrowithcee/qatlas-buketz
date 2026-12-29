import type { HistoryEntry, HistoryNames } from "@/lib/tasks";
import { displayValue, PRIORITY_LABELS } from "../values";
import { toLocalTime } from "@/lib/tasks/local-time";
import { entryTime } from "./entry-time";

/** One visible entry of the history as a sentence. It follows the name of who acted and holds no id. */

const GONE = "(nicht mehr vorhanden)";
const NONE = "leer";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const SUBJECTS: Record<string, string> = {
  title: "den Titel",
  status: "den Status",
  type: "den Typ",
  priority: "die Priorität",
  labels: "die Etiketten",
  assignee: "die Zuständigkeit",
  agent: "den Agent",
  planned: "den geplanten Termin",
  deadline: "die Deadline",
};

type Value = Record<string, unknown>;
const record = (value: unknown): Value =>
  value !== null && typeof value === "object" ? (value as Value) : {};

const quoted = (text: string) => `„${text}“`;

export function dateText(value: unknown): string {
  const { date, at, timeZone } = record(value);
  let values;
  if (typeof date === "string") values = { "x.date": [date] };
  else if (typeof at === "string" && typeof timeZone === "string") {
    const local = toLocalTime(at, timeZone);
    values = {
      "x.date": [local.date],
      "x.time": [local.time],
      "x.zone": [timeZone],
    };
  } else return NONE;
  return displayValue({ name: "x", label: "", kind: "moment" }, values) ?? NONE;
}

export function historyText(
  { field, oldValue, newValue }: HistoryEntry,
  { names, fieldTypes, shortIds }: HistoryNames,
  /** Off where the project hides short ids. */
  showIds = true,
): string {
  const name = (id: unknown) => {
    const found = typeof id === "string" ? names[id] : undefined;
    if (found === undefined) return GONE;
    const short = showIds ? shortIds[id as string] : undefined;
    return short ? `${short} ${quoted(found)}` : quoted(found);
  };
  const change = (subject: string, show: (value: unknown) => string) => {
    const shown = (value: unknown) =>
      value === null || (Array.isArray(value) && value.length === 0)
        ? NONE
        : show(value);
    return `hat ${subject} von ${shown(oldValue)} auf ${shown(newValue)} geändert`;
  };
  const list = (value: unknown) => [value].flat().map(name).join(", ");
  const added = newValue !== null;
  const other = name(newValue ?? oldValue);

  if (field.startsWith("customFields.")) {
    const id = field.slice("customFields.".length);
    const type = fieldTypes[id];
    if (!type) return "hat ein nicht mehr vorhandenes Feld geändert";
    // The value decides, not the type of the field: it may have been converted since.
    return change(name(id), (value) => {
      if (Array.isArray(value)) return list(value);
      if (typeof value === "boolean") return value ? "Ja" : "Nein";
      if (typeof value === "number") return String(value).replace(".", ",");
      const text = String(value);
      if (UUID.test(text) && (names[text] !== undefined || type !== "text")) {
        return name(text);
      }
      return DATE.test(text)
        ? text.split("-").reverse().join(".")
        : quoted(text);
    });
  }

  switch (field) {
    case "created":
      return typeof newValue === "string"
        ? `hat die Aufgabe ${quoted(newValue)} angelegt`
        : "hat die Aufgabe angelegt";
    case "deleted":
      return "hat die Aufgabe in den Papierkorb gelegt";
    case "restored":
      return "hat die Aufgabe wiederhergestellt";
    case "title":
      return change(SUBJECTS[field]!, (value) => quoted(String(value)));
    case "status":
    case "type":
    case "assignee":
    case "labels":
      return change(SUBJECTS[field]!, list);
    case "agent":
      return change(SUBJECTS[field]!, (value) => {
        const { name: agent, account } = record(value);
        return `${quoted(String(agent))} (${String(record(account).name)})`;
      });
    case "priority":
      return change(SUBJECTS[field]!, (value) =>
        quoted(
          (PRIORITY_LABELS as Record<string, string>)[String(value)] ??
            "unbekannt",
        ),
      );
    case "milestone":
      return newValue
        ? "hat die Aufgabe als Meilenstein gekennzeichnet"
        : "hat die Kennzeichnung als Meilenstein entfernt";
    case "planned":
    case "deadline":
      return change(SUBJECTS[field]!, dateText);
    case "description": {
      const length = (value: unknown) => Number(record(value).length ?? 0);
      return `hat die Beschreibung geändert (vorher ${length(oldValue)}, jetzt ${length(newValue)} Zeichen)`;
    }
    case "claim": {
      const until = record(newValue).expiresAt;
      if (typeof until !== "string") return "hat die Übernahme beendet";
      return oldValue === null
        ? `hat die Aufgabe übernommen, bis ${entryTime(until)}`
        : `hat die Übernahme bis ${entryTime(until)} verlängert`;
    }
    case "projects":
      return added
        ? `hat die Aufgabe dem Projekt ${other} zugeordnet`
        : `hat die Aufgabe aus dem Projekt ${other} genommen`;
    case "attachments": {
      const file = record(newValue ?? oldValue).name;
      const what = typeof file === "string" ? ` ${quoted(file)}` : "";
      return added
        ? `hat die Datei${what} angehängt`
        : `hat den Anhang${what} gelöst`;
    }
    case "blockedBy":
      return `hat ${added ? "eingetragen" : "entfernt"}, dass diese Aufgabe auf ${other} wartet`;
    case "blocks":
      return `hat ${added ? "eingetragen" : "entfernt"}, dass diese Aufgabe ${other} blockiert`;
    case "parent":
      return added
        ? `hat die Aufgabe ${other} untergeordnet`
        : `hat die Aufgabe aus der übergeordneten Aufgabe ${other} gelöst`;
    case "subtasks":
      return `hat die Unteraufgabe ${other} ${added ? "hinzugefügt" : "entfernt"}`;
    case "section": {
      const from = record(oldValue);
      const to = record(newValue);
      const section = (id: unknown) =>
        id === null || id === undefined
          ? "ohne Abschnitt"
          : `Abschnitt ${name(id)}`;
      return `hat die Aufgabe im Projekt ${name(to.project)} verschoben: von ${section(from.section)} nach ${section(to.section)}`;
    }
    case "position":
      return `hat die Aufgabe im Projekt ${name(record(newValue).project)} in der Reihenfolge verschoben`;
    default:
      // A kind that this page does not know yet. Its values could hold ids, so none is shown.
      return "hat etwas an der Aufgabe geändert";
  }
}
