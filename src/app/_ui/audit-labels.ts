/** The German words for the kinds of the audit log of a workspace. A new kind gets its entry here. */

import type { AuditAction, AuditKind } from "@/lib/audit";

type ActionLabel = { name: string; verb: string };

export const AUDIT_ACTION_LABELS: Record<AuditAction, ActionLabel> = {
  deleted: { name: "Gelöscht", verb: "gelöscht" },
  restored: { name: "Wiederhergestellt", verb: "wiederhergestellt" },
  moved: { name: "Verschoben", verb: "verschoben" },
  exported: { name: "Exportiert", verb: "exportiert" },
  shared: { name: "Freigegeben", verb: "freigegeben" },
  members: { name: "Mitglieder", verb: "geändert" },
  roles: { name: "Rollen", verb: "geändert" },
  groups: { name: "Gruppen", verb: "geändert" },
  access: { name: "Zugriffe", verb: "geändert" },
  tokens: { name: "Tokens", verb: "geändert" },
  settings: { name: "Einstellungen", verb: "geändert" },
};

type KindLabel = {
  name: string;
  /** In the accusative, with the definite and the indefinite article, and of several. */
  the: string;
  a: string;
  many: string;
  /** A value before or after a change in words. */
  value?: (value: Record<string, unknown>) => string;
};

const label = (
  name: string,
  the: string,
  a: string,
  many: string,
): KindLabel => ({ name, the, a, many });

const RETENTION = "die Aufbewahrung des Protokolls";
const ALERT = "die Meldung von Auffälligem";

const KIND_LABELS: Record<AuditKind, KindLabel> = {
  task: label("Aufgabe", "die Aufgabe", "eine Aufgabe", "Aufgaben"),
  comment: label(
    "Kommentar",
    "den Kommentar zu",
    "einen Kommentar",
    "Kommentare",
  ),
  page: label("Seite", "die Seite", "eine Seite", "Seiten"),
  board: label("Board", "das Board", "ein Board", "Boards"),
  file: label("Datei", "die Datei", "eine Datei", "Dateien"),
  file_version: label(
    "Frühere Version einer Datei",
    "eine frühere Version der Datei",
    "eine frühere Version einer Datei",
    "Versionen",
  ),
  folder: label("Ordner", "den Ordner", "einen Ordner", "Ordner"),
  base_table: label("Tabelle", "die Tabelle", "eine Tabelle", "Tabellen"),
  base_field: label("Feld", "das Feld", "ein Feld", "Felder"),
  base_entry: label("Eintrag", "den Eintrag", "einen Eintrag", "Einträge"),
  entry_comment: label(
    "Kommentar",
    "den Kommentar zu",
    "einen Kommentar",
    "Kommentare",
  ),
  app: label("App", "die App", "eine App", "Apps"),
  project: label("Projekt", "das Projekt", "ein Projekt", "Projekte"),
  teamspace: label(
    "Teamspace",
    "den Teamspace",
    "einen Teamspace",
    "Teamspaces",
  ),
  base: label("Base", "die Base", "eine Base", "Bases"),
  template: label("Vorlage", "die Vorlage", "eine Vorlage", "Vorlagen"),
  chat_channel: label("Channel", "den Channel", "einen Channel", "Channels"),
  workspace: label(
    "Workspace",
    "den Workspace",
    "einen Workspace",
    "Workspaces",
  ),
  member: label("Mitglied", "das Mitglied", "ein Mitglied", "Mitglieder"),
  agent: label(
    "Agent des Workspace",
    "den Agent des Workspace",
    "einen Agent des Workspace",
    "Agents des Workspace",
  ),
  invitation: label(
    "Einladung",
    "die Einladung",
    "eine Einladung",
    "Einladungen",
  ),
  role: label("Rolle", "die Rolle", "eine Rolle", "Rollen"),
  group: label("Gruppe", "die Gruppe", "eine Gruppe", "Gruppen"),
  audit_retention: {
    ...label(
      "Aufbewahrung des Protokolls",
      RETENTION,
      RETENTION,
      "Aufbewahrungen",
    ),
    value: ({ months }) => `${months} ${months === 1 ? "Monat" : "Monate"}`,
  },
  audit_alert: {
    ...label("Meldung von Auffälligem", ALERT, ALERT, "Meldungen"),
    value: (value) => {
      const { contents } = value;
      // Of one token, by the kind of action.
      if (contents === undefined) {
        return Object.entries(value)
          .map(
            ([action, told]) =>
              `${auditAction(action).name}: ${told ? "Melden" : "Nicht melden"}`,
          )
          .join(", ");
      }
      return contents === null
        ? "Nicht melden"
        : `Ab ${contents} ${contents === 1 ? "Inhalt" : "Inhalten"} in 10 Minuten`;
    },
  },
  token: label("Token", "das Token", "ein Token", "Tokens"),
  webhook: label("Webhook", "den Webhook", "einen Webhook", "Webhooks"),
  automation: label("Regel", "die Regel", "eine Regel", "Regeln"),
  task_status: label("Status", "den Status", "einen Status", "Status"),
  task_type: label(
    "Aufgabentyp",
    "den Aufgabentyp",
    "einen Aufgabentyp",
    "Aufgabentypen",
  ),
  status_list: label(
    "Statusliste",
    "die Statusliste",
    "eine Statusliste",
    "Statuslisten",
  ),
  type_list: label(
    "Typenliste",
    "die Typenliste",
    "eine Typenliste",
    "Typenlisten",
  ),
  label: label("Etikett", "das Etikett", "ein Etikett", "Etiketten"),
  page_type: label(
    "Seitentyp",
    "den Seitentyp",
    "einen Seitentyp",
    "Seitentypen",
  ),
  project_status: label(
    "Projektstatus",
    "den Projektstatus",
    "einen Projektstatus",
    "Projektstatus",
  ),
  synonym: label("Synonyme", "die Synonyme", "Synonyme", "Synonyme"),
  field: label("Feld", "das Feld", "ein Feld", "Felder"),
};

const UNKNOWN = label("Inhalt", "den Inhalt", "einen Inhalt", "Inhalte");

// The database may name a kind that this code does not know yet.
export const auditKind = (kind: string): KindLabel =>
  Object.hasOwn(KIND_LABELS, kind) ? KIND_LABELS[kind as AuditKind] : UNKNOWN;

export const auditAction = (action: string): ActionLabel =>
  Object.hasOwn(AUDIT_ACTION_LABELS, action)
    ? AUDIT_ACTION_LABELS[action as AuditAction]
    : { name: "Sonstiges", verb: "geändert" };
