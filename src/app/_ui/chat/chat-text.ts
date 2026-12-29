import type { ChatError } from "./api";

/** Why something in the chat did not work. Null: the page was loaded again before there was an answer. */
export function problemText(error: ChatError | null): string {
  if (error === null) {
    return "Beim Neuladen war noch offen, ob die Nachricht angekommen ist.";
  }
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

export const messageCount = (count: number) =>
  count === 1 ? "1 neue Nachricht" : `${count} neue Nachrichten`;
