import { z } from "zod";
import { MAX_CALENDAR_BYTES } from "@/lib/link-previews/protocol";

/**
 * What the reader makes of a foreign calendar, and in which limits. No calendar library may be imported here. A time is
 * a date, an instant (with Z) or, without a zone, what the clock shows wherever it is read. An end is exclusive.
 */

export const MAX_CALENDAR_EVENTS = 20_000;
export const MAX_MONTHS_PER_REQUEST = 40;
export const MAX_DATES_PER_MONTH = 2_000;
/** Of the dates of a month as JSON. */
export const MAX_MONTH_BYTES = 512 * 1024;
export const CALENDAR_TEXT_LIMITS = {
  title: 200,
  location: 200,
  url: 500,
} as const;
/** The rest of a calendar grows a little when it is written anew. */
export const MAX_KEPT_BYTES = 2 * MAX_CALENDAR_BYTES;

export const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const time = z.string().regex(/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\dZ?)?$/);
const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.isWellFormed() && !/\p{Cc}/u.test(value))
    .nullable();

export const calendarDateSchema = z.strictObject({
  /** The same in every month that the date touches. */
  key: z.string().regex(/^[0-9a-f]{16}(?:-\d{1,5})?$/),
  title: text(CALENDAR_TEXT_LIMITS.title),
  location: text(CALENDAR_TEXT_LIMITS.location),
  url: text(CALENDAR_TEXT_LIMITS.url).refine(
    (value) => value === null || value.startsWith("https://"),
  ),
  start: time,
  end: time,
});
export type CalendarDate = z.infer<typeof calendarDateSchema>;

export const readCalendarSchema = z.object({
  status: z.literal("calendar"),
  /** The calendar with nothing but what its dates are made of, to be read again for other months. */
  content: z
    .string()
    .max(MAX_KEPT_BYTES)
    .refine((value) => value.isWellFormed() && !value.includes("\0")),
  months: z
    .array(
      z.object({
        month: z.string().regex(MONTH),
        dates: z.array(calendarDateSchema).max(MAX_DATES_PER_MONTH),
        /** There are more dates than fit, or something could not be read in time or at all. */
        incomplete: z.boolean(),
      }),
    )
    .max(MAX_MONTHS_PER_REQUEST),
});
export type ReadCalendar = z.infer<typeof readCalendarSchema>;
export type CalendarMonth = ReadCalendar["months"][number];
