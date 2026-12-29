import { STORAGE_LIMIT_MESSAGE } from "../storage-limit-text";
import { ChatError, HELD_BACK, NOT_UPLOADED } from "./api";

/** Why something in the chat did not work. Null: the page was loaded again before there was an answer. */
export function problemText(error: ChatError | null): string {
  if (error === null) {
    return "Beim Neuladen war noch offen, ob die Nachricht angekommen ist.";
  }
  if (error.code === NOT_UPLOADED || error.field === "files") {
    return "Nicht alle Dateien waren hochgeladen.";
  }
  if (error.code === HELD_BACK) return "Die Nachricht davor fehlt noch.";
  switch (error.status) {
    case 0:
      return "Keine Verbindung.";
    case 400:
    case 413:
    case 422:
      return "Die Nachricht ist zu lang oder enthält Zeichen, die sich nicht speichern lassen.";
    case 401:
      return "Du bist abgemeldet.";
    case 403:
      return "Du bist nicht mehr in diesem Channel, oder dir fehlt das Recht dazu.";
    case 404:
      return "Das gibt es nicht mehr.";
    case 409:
      return "Der Channel ist archiviert.";
    case 429:
      return "Das war zu viel in kurzer Zeit. Warte einen Moment.";
    default:
      return "Das hat gerade nicht geklappt.";
  }
}

export const asChatError = (error: unknown) =>
  error instanceof ChatError ? error : new ChatError(0);

/** Why something about a channel did not work. A 409 says what the caller knows it means. */
export function channelProblem(error: unknown, taken?: string): string {
  const { status } = asChatError(error);
  if (status === 409 && taken) return taken;
  if (status === 403) return "Dir fehlt das Recht dazu.";
  if (status === 400) {
    return "Die Eingabe ist zu lang oder enthält Zeichen, die sich nicht speichern lassen.";
  }
  return problemText(asChatError(error));
}

/** Why no task was made from a message. */
export function taskProblem(error: unknown): string {
  const { status, code, field } = asChatError(error);
  if (code === "task_exists") {
    return "Aus dieser Nachricht gibt es schon eine Aufgabe.";
  }
  const why =
    status === 403
      ? "Dir fehlt das Recht dazu, im Projekt oder in diesem Channel."
      : status === 400
        ? "Das Projekt gibt es nicht mehr. Wähle ein anderes."
        : status === 409
          ? field === "projectId"
            ? "Das Projekt verlangt Angaben, die aus einer Nachricht nicht hervorgehen. Lege die Aufgabe dort an oder wähle ein anderes Projekt."
            : "Die Nachricht ist gelöscht oder der Channel archiviert."
          : problemText(asChatError(error));
  return `Keine Aufgabe angelegt. ${why}`;
}

/** Why a file was not copied into a project or teamspace. */
export function storeProblem(error: unknown): string {
  const { status, field } = asChatError(error);
  const why =
    status === 507
      ? STORAGE_LIMIT_MESSAGE
      : status === 403
        ? "Du darfst dort nichts bearbeiten."
        : status === 404
          ? "Den Ort oder die Datei gibt es nicht mehr."
          : status === 400
            ? "Den Ordner gibt es nicht mehr. Wähle einen anderen."
            : status === 409
              ? field === "place"
                ? "Der Ort ist archiviert."
                : "Die Datei ist noch nicht geprüft oder zu groß zum Kopieren."
              : status === 503
                ? "Der Speicher antwortet nicht. Versuche es gleich noch einmal."
                : problemText(asChatError(error));
  return `Nicht abgelegt. ${why}`;
}

/** Empty for the channel of a place, which has no members. */
export const memberCountText = (count: number | null) =>
  count === null ? "" : count === 1 ? "1 Mitglied" : `${count} Mitglieder`;

export const messageCount = (count: number) =>
  count === 1 ? "1 neue Nachricht" : `${count} neue Nachrichten`;
export const replyCount = (count: number) =>
  count === 1 ? "1 neue Antwort" : `${count} neue Antworten`;
export const repliesText = (count: number) =>
  count === 0
    ? "Noch keine Antworten"
    : count === 1
      ? "1 Antwort"
      : `${count} Antworten`;
