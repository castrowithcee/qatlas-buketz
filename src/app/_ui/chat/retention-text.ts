import { DEFAULT_TIME_ZONE } from "@/lib/accounts/time-zone-rules";
import type { ChatRetention } from "@/lib/chat";
import { daysLabel } from "../trash-days";

const moment = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});

export const retentionLabel = (days: number | null) =>
  daysLabel(days ?? "unlimited");

/** From when on a shorter time counts. */
export const retentionStart = ({ from }: NonNullable<ChatRetention["next"]>) =>
  `Ab dem ${moment.format(new Date(from))}`;

/** What everybody who reads the chat is told before that. */
export const retentionNotice = (next: NonNullable<ChatRetention["next"]>) =>
  `${retentionStart(next)} löscht Qatlas One hier Nachrichten, die älter als ${retentionLabel(next.days)} sind. Ein Thread zählt nach seiner letzten Antwort.`;

/** What a shorter time takes with it, for the whole workspace. */
export function retentionLoss(messages: number): string {
  const what =
    messages === 0
      ? "Dadurch verschwindet noch keine Nachricht."
      : `${messages === 1 ? "1 Nachricht verschwindet" : `${messages.toLocaleString("de-DE")} Nachrichten verschwinden`} dadurch endgültig, gezählt über alle Channels und Direktnachrichten.`;
  return `${what} Die kürzere Dauer gilt in sieben Tagen. Bis dahin steht im Chat ein Hinweis, und du kannst sie zurücknehmen.`;
}
