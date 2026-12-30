/**
 * What may be said about the services of the instance: a fixed list, so that no address, name of a
 * server or message of a driver gets into an answer. No imports, components in the browser use it too.
 */

export const STATUSES = [
  "ok",
  /** Turned off on purpose. */
  "off",
  /** Somebody else takes care of it. */
  "external",
  "warning",
  "error",
  "unknown",
] as const;
export type ServiceStatus = (typeof STATUSES)[number];

/** What the overview counts as a trouble. */
export const isTrouble = (status: ServiceStatus) =>
  status === "warning" || status === "error";

/** In the order in which they are shown. */
export const SERVICE_LABELS = {
  database: "Datenbank",
  storage: "Dateispeicher",
  virusScan: "Virenprüfung",
  mail: "Mailversand",
  jobs: "Hintergrundaufgaben",
  liveEditing: "Gemeinsames Bearbeiten",
  push: "Hinweise auf dem Handy",
  fileReading: "Lesen von Dateien",
  linkPreviews: "Link-Vorschau",
  backup: "Letzte Sicherung",
} as const;
export type Service = keyof typeof SERVICE_LABELS;

type Told = {
  status: Exclude<ServiceStatus, "ok">;
  message: string;
  /** What to do about it. Only missing where nothing is wrong. */
  next?: string;
};

const RESTART = "Starte ihn und lies sein Log, wenn er wieder endet.";

/** The one place of the texts. Several services may have the same reason. */
export const REASONS = {
  not_checked: {
    status: "unknown",
    message: "Der Zustand ließ sich gerade nicht lesen.",
    next: "Lade die Seite neu. Bleibt es dabei, prüfe zuerst die Datenbank.",
  },
  database_no_answer: {
    status: "error",
    message: "Die Datenbank antwortet nicht rechtzeitig.",
    next: "Prüfe die Auslastung und den freien Platz des Servers und lies das Log der Datenbank.",
  },
  database_slow: {
    status: "warning",
    message: "Die Datenbank antwortet langsam.",
    next: "Prüfe die Auslastung des Servers, vor allem Arbeitsspeicher und Datenträger.",
  },
  storage_misconfigured: {
    status: "error",
    message: "Die Einstellungen des Dateispeichers sind nicht gültig.",
    next: "Prüfe die Werte STORAGE_* in der Konfiguration der Instanz und starte sie neu.",
  },
  storage_no_answer: {
    status: "error",
    message: "Der Dateispeicher antwortet nicht oder arbeitet fehlerhaft.",
    next: "Prüfe, ob der Datenträger eingebunden oder der Speicheranbieter erreichbar ist.",
  },
  storage_refused: {
    status: "error",
    message:
      "Der Speicheranbieter lehnt den Zugriff ab, oder der Bucket fehlt.",
    next: "Prüfe Bucket, Region, Schlüssel und deren Rechte zum Lesen, Schreiben und Löschen.",
  },
  storage_not_writable: {
    status: "error",
    message: "Die App darf im Dateispeicher nicht lesen oder schreiben.",
    next: "Prüfe Eigentümer und Rechte des Verzeichnisses und ob der Datenträger nur lesbar eingebunden ist.",
  },
  storage_full: {
    status: "error",
    message: "Der Datenträger des Dateispeichers ist voll.",
    next: "Schaffe Platz auf dem Datenträger oder vergrößere ihn.",
  },
  scan_off: {
    status: "off",
    message:
      "Die Virenprüfung ist abgeschaltet. Neue Dateien werden nicht geprüft.",
  },
  scan_misconfigured: {
    status: "error",
    message: "Der Wert VIRUS_SCAN ist nicht gültig.",
    next: "Setze VIRUS_SCAN in der Konfiguration der Instanz auf 1 oder 0 und starte sie neu.",
  },
  scan_no_answer: {
    status: "error",
    message:
      "Der Virenscanner antwortet nicht. Neue Dateien sehen nur die Hochladenden.",
    next: "Prüfe, ob er läuft und genug Arbeitsspeicher hat. Nach dem ersten Start braucht er einige Minuten.",
  },
  scan_no_signatures: {
    status: "error",
    message: "Der Virenscanner hat noch keine Signaturen.",
    next: "Prüfe, ob er das Internet erreicht, und lies sein Log.",
  },
  scan_signatures_old: {
    status: "warning",
    message:
      "Die Signaturen des Virenscanners sind älter als 7 Tage. Neue Schadsoftware erkennt er vielleicht nicht.",
    next: "Prüfe, ob er das Internet erreicht, und lies sein Log.",
  },
  mail_not_configured: {
    status: "error",
    message:
      "Der Mailversand ist nicht eingerichtet. Einladungen und Links für neue Passwörter kommen nicht an.",
    next: "Trage die Werte SMTP_* in der Konfiguration der Instanz ein und starte sie neu.",
  },
  mail_misconfigured: {
    status: "error",
    message: "Die Einstellungen des Mailversands sind nicht gültig.",
    next: "Prüfe die Werte SMTP_* und MAIL_FROM in der Konfiguration der Instanz. Benutzer und Passwort gehören zusammen.",
  },
  mail_no_answer: {
    status: "error",
    message:
      "Der Mailserver antwortet nicht rechtzeitig oder bricht die Verbindung ab.",
    next: "Prüfe Server, Port und Verschlüsselung in den Werten SMTP_*. Manche Anbieter von Servern sperren die Ports für Mail.",
  },
  mail_login_refused: {
    status: "error",
    message: "Der Mailserver lehnt die Anmeldung ab.",
    next: "Prüfe Benutzer und Passwort des Mailkontos in der Konfiguration der Instanz und starte sie neu.",
  },
  mail_failed: {
    status: "warning",
    message:
      "In den letzten 7 Tagen wurden Nachrichten nach mehreren Versuchen nicht verschickt.",
    next: "Lies das Log der Hintergrundaufgaben. Diese Nachrichten gehen nicht von selbst noch einmal hinaus.",
  },
  mail_waiting: {
    status: "warning",
    message: "Nachrichten warten seit mehr als 5 Minuten auf den Versand.",
    next: "Lies das Log der Hintergrundaufgaben. Der Mailserver nimmt sie vielleicht nur langsam an.",
  },
  worker_stopped: {
    status: "error",
    message:
      "Der Dienst für Hintergrundaufgaben läuft nicht. Prüfungen, Hinweise und das Aufräumen stehen still.",
    next: RESTART,
  },
  jobs_failed: {
    status: "warning",
    message:
      "In den letzten 7 Tagen sind Aufgaben nach mehreren Versuchen gescheitert.",
    next: "Lies das Log der Hintergrundaufgaben. Dort steht je Aufgabe ihre Art und der Fehler.",
  },
  jobs_waiting: {
    status: "warning",
    message: "Aufgaben warten seit mehr als 15 Minuten.",
    next: "Nach einem großen Import ist das normal. Sonst prüfe die Auslastung des Servers und das Log der Hintergrundaufgaben.",
  },
  live_no_answer: {
    status: "error",
    message:
      "Der Dienst für das gemeinsame Bearbeiten antwortet nicht. Seiten lassen sich lesen, aber nicht im Editor ändern.",
    next: RESTART,
  },
  push_off: {
    status: "off",
    message:
      "Hinweise auf dem Handy sind abgeschaltet, weil der Schlüssel VAPID_PRIVATE_KEY fehlt. Sie erscheinen nur in der App.",
  },
  push_misconfigured: {
    status: "error",
    message:
      "Hinweise auf dem Handy gehen nicht hinaus, weil der Schlüssel oder die Kontaktadresse nicht gültig ist.",
    next: "Prüfe VAPID_PRIVATE_KEY. Die Instanz braucht außerdem eine Adresse mit https oder eine E-Mail-Adresse in MAIL_FROM.",
  },
  push_failed: {
    status: "warning",
    message:
      "In den letzten 7 Tagen kamen Hinweise nicht auf dem Handy an. Sie stehen in der App.",
    next: "Prüfe, ob der Server das Internet über Port 443 erreicht, und lies das Log der Hintergrundaufgaben.",
  },
  worker_silent: {
    status: "unknown",
    message:
      "Diesen Dienst erreichen nur die Hintergrundaufgaben, und sie haben zuletzt nichts gemeldet.",
    next: "Behebe zuerst eine Störung der Hintergrundaufgaben. Nach einem Start dauert die Meldung bis zu einer Minute.",
  },
  reading_no_answer: {
    status: "error",
    message:
      "Der Dienst zum Lesen von Dateien antwortet nicht. Die Suche findet den Inhalt neuer Dateien noch nicht.",
    next: `${RESTART} Offene Dateien holt er nach.`,
  },
  previews_off: {
    status: "off",
    message: "Link-Vorschauen sind in den Einstellungen abgeschaltet.",
  },
  previews_no_answer: {
    status: "error",
    message:
      "Der Dienst für Link-Vorschauen antwortet nicht. Neue Links zeigen nur ihre Adresse.",
    next: RESTART,
  },
  backup_external: {
    status: "external",
    message: "Diese Instanz wird außerhalb von Qatlas One gesichert.",
  },
  backup_never: {
    status: "warning",
    message: "Es gibt noch keine Sicherung.",
    next: "Richte die tägliche Sicherung nach der Anleitung ein. Sicherst du auf anderem Weg, kennzeichne das in den Einstellungen.",
  },
  backup_old: {
    status: "warning",
    message: "Die letzte Sicherung ist älter als 7 Tage.",
    next: "Prüfe, ob der Zeitplan für die Sicherung noch läuft und ob am Ziel Platz ist.",
  },
} as const satisfies Record<string, Told>;
export type Reason = keyof typeof REASONS;
export const REASON_KEYS = Object.keys(REASONS) as [Reason, ...Reason[]];

/** For a backup of an instance that keeps its files in a bucket. */
export const FILES_AT_PROVIDER_NOTE =
  "Die Dateien liegen bei einem Speicheranbieter und sind nicht Teil der Sicherung. Sichere sie dort.";
/** Always shown with the storage. It must not depend on whether something is left out. */
export const STORAGE_NOTE =
  "Persönliche Bereiche zählen je Workspace erst mit, wenn dort mindestens drei Personen Dateien haben, und nur gerundet. Welcher Workspace das betrifft, steht hier nicht.";
