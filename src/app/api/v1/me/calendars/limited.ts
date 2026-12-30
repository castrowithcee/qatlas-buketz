import { errors } from "@/lib/api/errors";
import { OTHER_CALENDAR_RATE_LIMIT } from "@/lib/calendars/other-rules";

export const calendarSyncsLimited = (retryAfter: number) =>
  errors.rateLimited(retryAfter, {
    name: "calendar_syncs",
    value: OTHER_CALENDAR_RATE_LIMIT.max,
  });
