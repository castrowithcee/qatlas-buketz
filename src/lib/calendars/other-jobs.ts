import type { PoolClient } from "pg";
import { enqueueOnce } from "@/lib/jobs";

/** The jobs for calendars of others. Their payloads hold ids and nothing else. */

export const CALENDAR_SYNC_JOB = "calendars.sync";
export const CALENDAR_MONTHS_JOB = "calendars.months";
/** Together some minutes: the reader may be busy with a large file. */
export const CALENDAR_JOB_ATTEMPTS = 5;

type Client = Pick<PoolClient, "query">;

export const enqueueCalendarSync = (client: Client, sourceId: string) =>
  enqueueOnce(
    client,
    CALENDAR_SYNC_JOB,
    sourceId,
    { sourceId },
    CALENDAR_JOB_ATTEMPTS,
  );

/** Works out the months that the entry waits for. */
export const enqueueCalendarMonths = (
  client: Client,
  calendarId: string,
  sourceId: string,
) =>
  enqueueOnce(
    client,
    CALENDAR_MONTHS_JOB,
    calendarId,
    { calendarId, sourceId },
    CALENDAR_JOB_ATTEMPTS,
  );
