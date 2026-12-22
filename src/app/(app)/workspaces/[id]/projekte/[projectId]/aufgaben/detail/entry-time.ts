import { DEFAULT_TIME_ZONE } from "../values";

const format = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});

/** When a comment or an entry of the history was written. */
export const entryTime = (instant: string) => format.format(new Date(instant));
