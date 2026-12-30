import { z } from "zod";
import {
  MAX_OTHER_CALENDARS,
  MAX_SHOWN_DATES,
  MAX_SHOWN_DAYS,
  OTHER_CALENDAR_ERRORS,
  OTHER_CALENDAR_NAME_MAX,
  OTHER_CALENDAR_RATE_LIMIT,
} from "@/lib/calendars/other-rules";
import { COLORS } from "@/lib/catalogs/rules";
import { URL_MAX_LENGTH } from "@/lib/link-previews/protocol";
import { dayNumber } from "@/lib/tasks/calendar-days";
import type { Endpoint } from "../contract";

const name = z.string().trim().min(1).max(OTHER_CALENDAR_NAME_MAX);
const color = z.enum(COLORS);

export const otherCalendarSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  color,
  shown: z.boolean().meta({ description: "Whether its dates are shown." }),
  host: z.string().nullable().meta({
    description:
      "All that is ever told of the address. null when the server can no longer open it: remove the calendar and enter it again.",
  }),
  syncing: z.boolean().meta({
    description: "A comparison was asked for and is not over yet.",
  }),
  syncedAt: z.iso.datetime().nullable().meta({
    description: "When it last worked, null until the first time.",
  }),
  error: z.enum(OTHER_CALENDAR_ERRORS).nullable().meta({
    description:
      "Why the last comparison failed. The dates of the one before stay. unreachable is also said of an address that Qatlas One does not fetch, such as one in a private network.",
  }),
  paused: z.boolean().meta({
    description:
      "It failed for 30 days. Only asking for a comparison starts it again.",
  }),
});

export const otherCalendarParamsSchema = z.object({ calendarId: z.uuid() });
export const otherCalendarCreateSchema = z.strictObject({
  name,
  address: z.string().max(URL_MAX_LENGTH).meta({
    description:
      "Where the calendar is, in the format iCalendar. https, or webcal, which means the same. It is a secret: no answer has it.",
  }),
  color,
});
export const otherCalendarChangeSchema = z
  .strictObject({ name, color, shown: z.boolean() })
  .partial()
  .refine((change) => Object.keys(change).length > 0, {
    message: "Send 'name', 'color' or 'shown'.",
  });

export const calendarDatesQuerySchema = z
  .strictObject({
    from: z.iso.date().meta({ description: "The first day." }),
    to: z.iso.date().meta({
      description: `The last day, at most ${MAX_SHOWN_DAYS} days together.`,
    }),
  })
  .refine(
    ({ from, to }) =>
      to >= from && dayNumber(to) - dayNumber(from) < MAX_SHOWN_DAYS,
    {
      path: ["to"],
      message: `Expected a day from 'from' on, at most ${MAX_SHOWN_DAYS} days together.`,
    },
  );

const foreign = z.string().nullable();
export const calendarDatesSchema = z.object({
  timeZone: z
    .string()
    .meta({ description: "Of the account, which its days are in." }),
  calendars: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      color,
      state: z.enum(["waiting", "failed", "calculating", "ready"]).meta({
        description:
          "waiting: it was not fetched yet. failed: that did not work, so it has no dates. calculating: some of the days are still being worked out, ask again in a few seconds. ready: these are all dates.",
      }),
      incomplete: z.boolean().meta({
        description: `There are more than ${MAX_SHOWN_DATES} dates, or some of them could not be read.`,
      }),
    }),
  ),
  dates: z
    .array(
      z.object({
        calendarId: z.uuid(),
        key: z.string().meta({ description: "Unique within the calendar." }),
        title: foreign,
        location: foreign,
        url: foreign.meta({ description: "https only." }),
        day: z.iso.date(),
        lastDay: z.iso.date().meta({ description: "Included." }),
        startAt: z.iso.datetime().nullable().meta({
          description: "null, like endAt, for whole days.",
        }),
        endAt: z.iso.datetime().nullable(),
      }),
    )
    .meta({
      description:
        "By day. The texts are of others: show them as text and nothing else.",
    }),
});

const CALENDARS = "/api/v1/me/calendars";
const IN_PERSON =
  "Only in person: a token answers 403 token_not_allowed. Nobody else sees any of it, no owner and no instance admin.";
const LIMIT = `At most ${OTHER_CALENDAR_RATE_LIMIT.max} an hour together with the calendars entered, 429 with the limit calendar_syncs.`;

export const kalenderEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: CALENDARS,
    summary: "The calendars of others that the account shows",
    description: `By name. ${IN_PERSON}`,
    responses: { 200: z.object({ data: z.array(otherCalendarSchema) }) },
  },
  {
    method: "POST",
    path: CALENDARS,
    summary: "Enter a calendar of others",
    description: `Its dates come once it was fetched, which starts at once and then happens every 30 minutes. At most ${MAX_OTHER_CALENDARS}, one more is refused with 409, like one that the account has already. At most ${OTHER_CALENDAR_RATE_LIMIT.max} an hour together with the comparisons asked for, 429 with the limit calendar_syncs. ${IN_PERSON}`,
    body: otherCalendarCreateSchema,
    responses: { 201: otherCalendarSchema },
    errors: [409],
  },
  {
    method: "PATCH",
    path: `${CALENDARS}/{calendarId}`,
    summary: "Change name or color of a calendar, or show and hide it",
    description: `The address cannot be changed: enter the new one and remove the old. ${IN_PERSON}`,
    params: otherCalendarParamsSchema,
    body: otherCalendarChangeSchema,
    responses: { 200: otherCalendarSchema },
  },
  {
    method: "DELETE",
    path: `${CALENDARS}/{calendarId}`,
    summary: "Remove a calendar of others",
    description: IN_PERSON,
    params: otherCalendarParamsSchema,
    responses: { 204: null },
  },
  {
    method: "POST",
    path: `${CALENDARS}/{calendarId}/sync`,
    summary: "Bring a calendar of others up to date now",
    description: `Starts a comparison, also of a paused calendar. It is over when syncing is false. ${LIMIT} ${IN_PERSON}`,
    params: otherCalendarParamsSchema,
    responses: { 200: otherCalendarSchema },
  },
  {
    method: "GET",
    path: "/api/v1/me/calendar-dates",
    summary: "The dates of the calendars of others in some days",
    description: `Of the calendars that are switched on, the first ${MAX_SHOWN_DATES} of each. ${IN_PERSON}`,
    query: calendarDatesQuerySchema,
    responses: { 200: calendarDatesSchema },
  },
];
