import ical from "ical-generator";
import { addDays } from "@/lib/tasks/calendar-days";

/** The calendar of a subscription in the format of RFC 5545. The same tasks give the same text, byte for byte. */

export const HIDDEN_SUMMARY = "Aufgabe fällig";

export type FeedEntry = {
  taskId: string;
  kind: "planned" | "deadline";
  /** Null, like the project, where the workspace shows no titles. */
  title: string | null;
  projectName: string | null;
  url: string;
  /** An all-day date, or else the instant `at`. */
  day: string | null;
  at: string | null;
  updatedAt: string;
};

/** ical-generator escapes line breaks, but not the other control characters. */
const oneLine = (text: string) =>
  text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ");

const midnight = (day: string) => new Date(`${day}T00:00:00Z`);

export function buildCalendar(entries: readonly FeedEntry[]): string {
  const calendar = ical({
    prodId: { company: "Qatlas One", product: "Qatlas One", language: "DE" },
    name: "Qatlas One",
    ttl: 3600,
  });
  for (const entry of entries) {
    const title = entry.title === null ? null : oneLine(entry.title);
    const project =
      entry.projectName === null ? null : oneLine(entry.projectName);
    calendar.createEvent({
      id: `${entry.taskId}-${entry.kind}@qatlas-one`,
      stamp: new Date(entry.updatedAt),
      // The end of an all-day event is the day after it.
      ...(entry.day === null
        ? { start: new Date(entry.at!) }
        : {
            allDay: true,
            start: midnight(entry.day),
            end: midnight(addDays(entry.day, 1)),
          }),
      summary:
        title === null
          ? HIDDEN_SUMMARY
          : entry.kind === "deadline"
            ? `Deadline: ${title}`
            : title,
      description:
        project === null ? entry.url : `Projekt: ${project}\n${entry.url}`,
      url: entry.url,
    });
  }
  return calendar.toString();
}
